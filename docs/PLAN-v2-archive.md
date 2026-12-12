# PLAN v2: Reachwise (sellable outreach SaaS)

Positioning: "Reachwise: personalized, compliant cold outreach on autopilot, with a human in the loop." Name tweak from "Outreach Studio". Wedge vs Instantly/Lemlist: every email is AI-personalized from real lead data, safety-checked, and approved by you before it sends; LinkedIn is copy-ready drafts only (no automation, no scraping, ever).
Tweak to idea: v1 "approve each message" becomes "approve per step at enrolment" (approve the generated sequence for a lead once; cron sends later steps only if still PASS and lead not replied/unsubscribed). Keeps human approval without clicking daily.

## 1. Stack and constraints
- No build step. Vanilla ES modules + one CSS design system, hash-router SPA in `public/app/`. Landing is static HTML. Supabase JS vendored (exists). Charts are hand-written SVG. No frameworks.
- Express stays at `src/`, exported through `api/index.js`. Vercel: add `crons` to `vercel.json`, keep `framework:null`, `outputDirectory:public`, rewrites `/api/*` to function.
- Backend uses the user's JWT (RLS) for all user routes. Service-role key (`SUPABASE_SERVICE_ROLE_KEY`, server only) is used ONLY by: cron, unsubscribe page, inbound webhook. Each of these is scoped by signed token or secret and writes only the rows it targets. Document this deviation from the v1 "never service key" wording.
- Env: ANTHROPIC_API_KEY, RESEND_API_KEY, RESEND_WEBHOOK_SECRET, CRON_SECRET, APP_URL, UNSUB_SECRET (HMAC), SUPABASE_URL/ANON_KEY/SERVICE_ROLE_KEY. Names only in `.env.example`.

## 2. Files layout (new/changed)
```
public/index.html            landing (hero, demo, features, how, pricing, FAQ, CTA, footer)
public/landing/landing.js    reveal-on-scroll, count-up, animated demo, pricing toggle, FAQ accordion
public/auth.html             login/signup (split layout), replaces login.html
public/app.html              app shell (sidebar, topbar, <main id=view>)
public/app/main.js router.js api.js store.js ui.js(toast,modal,drawer,skeleton,cmdk) charts.js
public/app/views/{dashboard,leads,pipeline,campaigns,campaignEditor,queue,inbox,analytics,settings}.js
public/css/{tokens,base,components,landing,app}.css
public/unsubscribe is server-rendered (src/routes/public.js)
src/routes/{sequences,enrollments,send,replies,analytics,settings,cron,public,webhooks}.js
src/services/{email/index.js,email/resend.js,email/mailto.js,sequencer.js,unsub.js,limits.js}.js
supabase/migrations/002_v2.sql (idempotent; also append to schema.sql so fresh installs get all)
tests/ (jest+supertest on memdb, existing pattern)
```
Delete `login.html`, old `views.js` after parity.

## 3. Schema (002_v2.sql, idempotent: `if not exists`, `add column if not exists`, drop/create policies)
- profiles: + sender_name, sender_email, reply_to, signature, daily_limit int default 30 (1..200), timezone, physical_address (footer, compliance), onboarding_done bool.
- campaigns: + status (draft|active|paused|done), send_window_start/end (hours), icp fields already exist.
- sequence_steps: id, user_id, campaign_id fk cascade, step_no int, delay_days int (0 for step 1), subject_prompt/hint text, body_hint text, unique(campaign_id, step_no).
- enrollments: id, user_id, campaign_id fk, lead_id fk, status (active|paused|completed|replied|unsubscribed|stopped), current_step int, next_send_at timestamptz, last_sent_at, unique(campaign_id, lead_id); index (status, next_send_at).
- generated_messages: + step_no int default 1, enrollment_id fk, send_status (none|queued|sent|failed|bounced), provider_message_id, error text, `sent_at` exists. No open tracking in v2 (no opened_count column). REPLACE unique index `messages_lead_channel_uq` with unique(lead_id, channel, coalesce(enrollment_id,'0000..'), step_no) where approval_status<>'rejected' (needed for multi-step).
- leads: + pipeline_stage (new|contacted|replied|meeting|won|lost; separate from `status` safety/opt-out state), position numeric (kanban order), source text (manual|csv), unsubscribed_at timestamptz, notes text. Backfill pipeline_stage from status.
- suppressions: user_id, email lower, reason (unsubscribe|do_not_contact|bounce|complaint), unique(user_id, lower(email)). Checked before every send.
- send_log (or reuse outreach_history with event 'email_sent'): daily limit counted from outreach_history where event='email_sent' and created_at >= start of user's day. Reuse; no new table.
- RLS on all new tables: `user_id = auth.uid()` with the same fk-ownership checks as v1. Cron/webhook/unsub use service role.

## 4. API (all under /api, JWT unless noted; zod-less manual validation in src/validate.js)
- Existing kept: leads CRUD, import, score, history; messages generate/edit/validate/approve/reject/regenerate; campaigns CRUD; dashboard; followups.
- GET /leads?q=&status=&stage=&campaign=&sort=&page= ; POST /leads/bulk {ids, action: delete|status|enroll|score|tag}; POST /leads/import/preview (returns headers + suggested mapping + dupes) ; POST /leads/import (mapping, onDuplicate: skip|update); PATCH /leads/:id/stage {stage, position} (kanban); GET /leads/:id/timeline.
- GET/PUT /campaigns/:id/steps (replace full list, 1..5 steps); POST /campaigns/:id/enroll {leadIds|filter}; POST /campaigns/:id/launch|pause ; POST /campaigns/:id/generate (AI personalization for all steps of enrolled leads -> pending messages).
- GET /queue (pending messages, filter by campaign/validation); approve/reject/edit as v1; POST /messages/approve-bulk {ids} (skips FAIL).
- POST /messages/:id/send (manual immediate send, honors every guard); POST /leads/:id/replied; POST /enrollments/:id/stop.
- GET /analytics?range=7|30|90 -> sent, replies, reply_rate, unsubscribes, funnel(enrolled, sent, replied, meeting, won), series per day.
- GET/PUT /settings; GET /email/status -> {provider:'resend'|'mailto', ai:'anthropic'|'template'}.
- Public/secret: GET|POST /u/:token (unsubscribe page + one-click POST, HMAC token of user_id+lead_id); POST /api/webhooks/resend (verify svix signature with RESEND_WEBHOOK_SECRET; handles email.delivered, email.bounced, email.complained, inbound reply -> match by In-Reply-To/provider_message_id, mark replied, stop enrollment); GET /api/cron/run (requires `Authorization: Bearer $CRON_SECRET`, else 401).

## 5. Core logic (backend must make these true)
- Send guard (services/sequencer.js `canSend`): message approved AND PASS AND not already sent; lead has email; lead not do_not_contact/unsubscribed/replied; email not in suppressions; enrollment active; daily limit not reached (else leave queued, retry next cron); inside send window. Every send appends unsub footer (link + physical_address) and List-Unsubscribe + List-Unsubscribe-Post headers.
- Provider: `email.send()` -> Resend if RESEND_API_KEY else returns {mode:'mailto', mailto, copyText}; UI then shows "Open in mail app / Copy" and user confirms "mark sent" (recorded identically). Never claims sent when mode is mailto until confirmed.
- Cron (daily on Hobby `0 9 * * *`; document that Hobby crons are once/day, Pro can do hourly): per active enrollment with next_send_at<=now: canSend -> send approved step -> set current_step+1, next_send_at=now+delay_days; if next step has no approved message, generate it (PASS only) and park it in queue as pending (no auto-send of unapproved text); completes when steps exhausted. Idempotent: row lock via `update ... where status='active' and next_send_at<=now returning`, per-run cap (e.g. 50) to fit 10s timeout.
- Reply stops sequence (manual button or webhook). Replied lead -> stage 'replied'.
- AI: services/llm.js unchanged contract; prompt receives only lead/campaign/step data; output labeled `provider` in DB and UI badge "AI (Claude)" vs "Template draft". Safety validation runs on every generate/edit and again at send time.
- CSV: client parses (RFC4180, quoted fields), maps columns with auto-guess by header synonyms, server dedupes by lower(email) and within-file, returns {created, updated, skipped, invalid[]}. Cap 2000 rows/import.

## 6. Design system
- Palette (tokens.css, CSS vars, light + dark via `[data-theme]`, honors prefers-color-scheme, toggle persisted): ink #0B1020, surface #fff / #0F1424, bg #F6F7FB / #0A0E1A, primary indigo #5B5BF0 -> violet #8B5CF6 gradient, accent mint #22C55E, warn #F59E0B, danger #EF4444, border #E6E8F0. Status badge colors per state.
- Type: Inter (self-host woff2 in public/fonts or system-ui fallback; no render-blocking CDN), scale 12/14/16/20/28/40/64, tight tracking on headings, tabular-nums for stats. 4px spacing grid, radii 8/12/20, layered soft shadows, 1px borders.
- Components: button (primary gradient/secondary/ghost/danger, loading state), input, select, badge, card, table w/ sticky head + row hover + checkbox selection + bulk bar, tabs, drawer (focus trap, Esc), modal, toast stack, skeletons, empty states with CTA, stepper, kanban column/card, command palette (Ctrl/Cmd+K: navigate, new lead, search leads), tooltip, avatar initials.
- Motion: IntersectionObserver scroll reveals, count-up KPIs, SVG line/bar draw-in, animated hero product demo (CSS keyframes: lead card -> AI draft typing -> safety PASS check -> approved -> sent), drag ghost + drop settle on kanban, drawer slide, toast slide, button press. All under `prefers-reduced-motion: reduce` -> disabled.
- A11y: semantic landmarks, visible focus ring, labels on all inputs, aria-live toast region, kanban also operable via a "Move to" menu (keyboard alternative), contrast AA both themes. Responsive: sidebar collapses to bottom/hamburger <900px, tables scroll or card-ify <640px, kanban horizontal scroll-snap.
- Pricing is marketing-only (Free / Pro / Team); buttons go to signup; label clearly "billing not enabled yet" in README (no Stripe).

## 7. Tasks
Backend developer (in order)
1. 002_v2.sql + append to schema.sql; update memdb to support new tables/columns.
2. settings route + profile columns; email provider abstraction + status endpoint.
3. leads: filters/pagination, bulk, stage/position patch, timeline, import preview + mapping + dedupe.
4. sequence steps, enroll, launch/pause, campaign generate; fix unique-index/duplicate rule for steps.
5. send guard, /messages/:id/send, bulk approve, suppressions, unsub token + public page, footer/headers.
6. replies (manual) + Resend webhook (signature check) + cron route + vercel.json cron + 401 without secret.
7. analytics + dashboard KPIs (real counts only). 8. Jest tests for: guards, dedupe, cron idempotency, unsub, cron auth, FAIL cannot send, daily limit, RLS-shaped ownership (memdb). 9. `.env.example`, README setup.
Frontend developer (after backend contracts exist)
1. tokens/base/components CSS + ui.js (toast, modal, drawer, skeleton, theme). 2. auth.html + app shell + router + api client (401 -> auth). 3. Dashboard (KPIs, SVG charts). 4. Leads table + filters + bulk + import wizard (upload, map, preview, result) + detail drawer with timeline. 5. Pipeline kanban with drag-drop + keyboard menu, optimistic update with rollback on API failure. 6. Campaign list/editor (ICP, steps with delays, enrol picker, launch). 7. Review queue (side-by-side preview, safety panel, edit, bulk approve, send/mailto flow, LinkedIn tab with Copy). 8. Inbox/replies, analytics, settings (provider/AI status banners). 9. Landing page + unsub styling. 10. Command palette.
UI/UX polish agent (last)
1. Visual pass vs reference polish: spacing rhythm, shadows, gradients, dark mode audit. 2. Motion pass + reduced-motion. 3. Empty/loading/error states on every view. 4. Responsive checks at 375/768/1280. 5. A11y (tab order, focus trap, contrast, aria-live). 6. Lighthouse perf >=90 on landing (lazy demo, font-display swap, no layout shift).

## 8. Acceptance checks
Reviewer: no secrets in repo; service key only in cron/public/webhook files; every user route uses JWT client; all user text escaped on render (incl. unsubscribe page and emails' HTML); LinkedIn code path contains no network call; CRON 401 without bearer; webhook rejects bad signature; migration re-runs cleanly; no dead buttons (each action works or is marked unavailable); no fake stats on landing or app (demo is clearly labeled "illustrative").
Tester (`npm test` + manual with memdb mode): create lead -> campaign with 3 steps -> enroll -> generate -> FAIL message cannot approve/send; PASS approve -> send (mailto mode returns copy payload; mocked Resend records email_sent + history); second send same step rejected; daily limit 1 blocks second send; unsubscribe link marks lead + suppression, later sends blocked; reply marks replied and stops enrollment; cron with time travel sends step 2 only after delay, skips replied/DNC; CSV with quoted commas, duplicate rows, bad emails; kanban drag persists after reload; bulk actions; analytics numbers equal DB counts; dark mode and 375px layout render; reduced-motion disables animation.

## 9. Risks and limitations (put in README)
- Deliverability is on the user: needs own domain with SPF/DKIM/DMARC verified in Resend; no warmup, no bounce-based reputation management beyond webhook suppression; cold email carries legal duties (CAN-SPAM/GDPR/CASL): physical address and unsubscribe are enforced, lawful basis is the user's responsibility.
- No live-Supabase or live-Resend/Claude tests in CI: logic is tested on memdb with mocked providers; RLS policies and webhook signatures need a manual smoke test on a real project.
- Vercel Hobby cron is once per day and 10s function limit (batch capped); sends are not real-time. Inbound reply detection needs Resend inbound + DNS MX setup; otherwise manual "mark replied".
- No open/click tracking (privacy and deliverability); no LinkedIn automation or scraping, drafts to copy only; no lead enrichment/discovery data source (CSV/manual only); no billing (pricing is presentational); service-role usage in 3 server paths is a trust boundary to review; single-user accounts (no teams).
