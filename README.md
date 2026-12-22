# Reachwise

"Tell us what you're building. We'll find who'll back it, and help you ask." For college clubs, fests, communities, NGOs, creators and agencies in India (Bangalore by default; city is a setting).

The product, end to end: a chat-style **brief** per event, a **research agent** (job queue + worker) that fills a shared companies table with tiers, evidence and sources, a **matching engine** (capacity, willingness, reply score, expected value, a core/stretch/explore portfolio, reasons with source links, your corrections), **contact routes** with confidence, a **pitch writer** (facts with sources, reviewer pass, safety check, tone presets, walk-in and phone scripts), a **document kit** (tiered deck, one-pager, agreement template, NGO/CSR pack, media kit), **sending** (Gmail OAuth, Resend, mailto; follow-ups stop on reply), a **deal room**, a **deliverables tracker** and **sponsor reports** (PDF + share link), **memory and handover**, a **marketplace** (open-to-sponsor business profiles and a brand inbox), **plans and credits** (Razorpay test mode), and **ML readiness** (outcome logging, admin metrics, dataset export, baseline trainer). The earlier lead/campaign/sequence tools remain under "Outreach". Express API + vanilla JS frontend + Supabase (Postgres + Auth). **LinkedIn is copy-ready drafts only; there is no LinkedIn automation or scraping.**

## The assistant (voice-first)
`/app/` is a single conversation: say or type what you want to achieve, and Reachwise researches who can help, shows the evidence, and drafts the outreach. Nothing is sent until you tap Approve and then Send. The earlier dashboard is at `/app/studio.html` ("All my outreach").

```
npm install
npm run dev:assistant   # local, in-memory, uses your Claude Code login (`claude` CLI)
```
For a real deployment:
1. Run `supabase/migrations/006_assistant.sql` after 005. It also tightens the `research_jobs` insert policy.
2. Set `ANTHROPIC_API_KEY`, `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` (the server writes tasks, evidence and usage with it).
3. **Host on a long-running Node server** (`npm start`). Research takes minutes. On Vercel the function limit is 60s, so research only runs if you also host `npm run worker` elsewhere with the same Supabase project; the daily cron does not run it.
4. Serve over HTTPS: browsers only allow the microphone on HTTPS or localhost.

Voice uses the browser's own speech recognition and synthesis (no extra keys; your browser vendor may process the audio). Browsers without speech recognition, such as Firefox, are text only. Design, review decisions and API: `docs/brain/DESIGN.md`.

## Quick start (everything on mocks, no keys)
```
npm install
npm run dev        # http://localhost:3000, in-memory data, demo seed
npm test           # 130+ tests
npm run test:e2e   # headless-browser run through the real UI (needs: npm i --no-save playwright && npx playwright install chromium)
```
`npm run dev` clears the Supabase variables, turns on the mocks (`RESEARCH_MOCK`, `GMAIL_MOCK`, `RAZORPAY_MOCK`) and seeds four fictional Bangalore organisations, each labelled **(Demo)**: a club (CodeSprint, on the Club plan, with drafted pitches, documents and one confirmed deal), a fest, an NGO and an agency with two client workspaces, plus three open-to-sponsor businesses. Sponsors come from a fictional catalog on reserved `.example` domains, and **mail to demo sponsors is blocked**. Set `SEED_DEMO=0` to start empty. Data resets on restart.

## Real services (what to set up)
| Need | Env | Steps |
|---|---|---|
| Database | `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Run `supabase/migrations/003`, `004`, `005` (or `schema.sql` on a fresh project) in the SQL editor. Create a **private** Storage bucket named `documents`. |
| Live research | `ANTHROPIC_API_KEY` (web search) | Then run the worker: `npm run worker` (a separate long-running process; not on Vercel). Optional: `GOOGLE_PLACES_KEY`. |
| Email verification | `EMAIL_VERIFY_PROVIDER` (`zerobounce` or `hunter`), `EMAIL_VERIFY_KEY` | Without it, a free mail-server (MX) check is used and shown as lower confidence. |
| Sending bot (default) | `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, optional `SENDER_BRAND`, `RESEND_INBOUND_EMAIL`, `RESEND_WEBHOOK_SECRET` | Buy a domain, add it in Resend (use a subdomain like `mail.yourdomain.in`), add the SPF/DKIM/DMARC records it shows, and set the From address. For reply detection add an inbound subdomain with Resend's MX record and a webhook to `<APP_URL>/api/webhooks/resend` for `email.received`, `email.bounced`, `email.complained`. Users connect nothing. |
| Gmail sending (optional) | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `TOKEN_ENC_KEY` | Google Cloud Console: create a project, configure the OAuth consent screen, enable the Gmail API, create an OAuth client (Web). Authorised redirect URI: `<APP_URL>/api/email/gmail/callback`. Scopes used: `gmail.send` and `userinfo.email` only. `TOKEN_ENC_KEY` is 32+ random characters; refresh tokens are stored AES-GCM encrypted. `gmail.send` is a restricted-scope-adjacent sensitive scope: expect Google verification before more than 100 users. |
| Payments | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` (**test keys only**, `rzp_test_...`), `RAZORPAY_WEBHOOK_SECRET` | In the Razorpay dashboard (test mode) add a webhook to `<APP_URL>/api/webhooks/razorpay` for `payment.captured`, `order.paid` and `payment.failed`. Live keys are refused on purpose. |
| Admin metrics | `ADMIN_EMAILS` | Comma-separated emails that can open Metrics. |
| ML | `npm run ml:export`, `npm run ml:train` | Needs the service-role key. See `scripts/ml/`. |

## Setup (classic)
1. `npm install`
2. Create a Supabase project. **Fresh database:** run `supabase/schema.sql` (v1 + v2: tables, indexes, RLS, compliance triggers, grants). **Existing v1 database:** run only `supabase/migrations/002_v2.sql`. Both files are idempotent and safe to re-run, including after v2 data exists.
3. `cp .env.example .env` and fill `SUPABASE_URL` and `SUPABASE_ANON_KEY` (browser-safe values). Server-only extras are listed in `.env.example`. Optionally set `ANTHROPIC_API_KEY` (default model `claude-sonnet-5-5`, override with `ANTHROPIC_MODEL`) or, if that is unset, `GROQ_API_KEY` (`GROQ_MODEL`, default `llama-3.3-70b-versatile`); with neither, messages use a clearly labeled template fallback. `RESEND_FROM_EMAIL` is the default sender and `DAILY_EMAIL_LIMIT` an optional global daily cap.
4. `npm start`, open http://localhost:3000, create an account on the sign-in page.
5. `npm test`

The browser sends the user's Supabase JWT to `/api`; the server forwards it to Supabase so Row Level Security applies per user. If email confirmation is on in your Supabase project, confirm the email before signing in.

## Dev mode
Opt-in only: set `DEV_MODE=1` (e.g. `npm run dev`) with the Supabase vars unset. Data is in memory (lost on restart) and **any bearer token is accepted as one shared local user**. Without Supabase config and without `DEV_MODE=1`, `/api` returns 503 (except `/api/health`, `/api/config`). Dev mode is never enabled when `NODE_ENV=production` or on Vercel.

## Deploy to Vercel
1. Database: fresh project -> run `supabase/schema.sql`; existing v1 project -> run `supabase/migrations/002_v2.sql` (SQL editor).
2. Push the repo and import it in Vercel (framework preset: Other; no build command).
3. Set environment variables: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET`, `UNSUB_SECRET` (required: without it sends are blocked with `unsub_not_configured`; the built-in default exists only in `DEV_MODE`), `APP_URL`; optionally `ANTHROPIC_API_KEY`, `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`. Do not set `DEV_MODE`.
4. Deploy. `vercel.json` rewrites `/api/*` and `/u/*` (unsubscribe page) to the serverless function `api/index.js` (the Express app); `public/` is served statically. It also registers the cron `0 9 * * *` calling `/api/cron/run`; Vercel sends `Authorization: Bearer $CRON_SECRET` automatically.
5. In Supabase Auth settings, set the Site URL / redirect URLs to your Vercel domain.

The browser gets `SUPABASE_URL` and the anon key from `/api/config` (no token needed); the anon key is public by design and protected by RLS. The Supabase browser library is vendored at `public/vendor/` (no third-party script CDN). A CSP and other security headers are set in `src/server.js` and, for static files, by the `headers` block in `vercel.json` (which deliberately excludes `/u/*` and `/api/*`: the unsubscribe page sets its own relaxed `style-src`); `connect-src` allows your Supabase origin from `SUPABASE_URL`.

Rate limiting (60 requests/minute per user, override with `RATE_LIMIT_MAX`) applies to generate, regenerate, validate and CSV import. It is in-memory per serverless instance, so it is best-effort on Vercel, not a global limit.

## Service-role key (trust boundary)
`SUPABASE_SERVICE_ROLE_KEY` bypasses RLS. It is read only in `src/admin.js`, which only `src/routes/cron.js`, `src/routes/public.js` (unsubscribe) and `src/routes/webhooks.js` import. Each is gated by a secret or signature (`CRON_SECRET` bearer, HMAC-signed unsubscribe token, Svix signature) and scopes writes to the targeted rows by `user_id`. Every other route uses the caller's JWT, so RLS applies. The key is never returned by `/api/config`.

## Email sending
- **Sending bot (default).** One Resend account on *your* domain sends for every user; users connect nothing and give no keys. Set `RESEND_API_KEY` and `RESEND_FROM_EMAIL` (e.g. `outreach@mail.yourdomain.in`, on a Resend-verified domain with SPF/DKIM/DMARC). Every email is sent From that address as `"<user's name> via <SENDER_BRAND>"`, with Reply-To set to the user's own email (`reply_to`, else `sender_email` from Settings), so sponsors reply straight to the user. A user can never send as an address they do not own. Without `RESEND_FROM_EMAIL`, sends are refused with `sender_not_configured`.
- **Reply detection (optional).** Set `RESEND_INBOUND_EMAIL` to an address on a Resend inbound domain (MX records pointed at Resend, webhook `email.received` enabled). Reply-To then also carries `replies+<lead id>@that-domain`; a reply from that lead's own address marks the lead replied and stops follow-ups. Without it, users mark replies in the deal room.
- **Gmail (optional).** A user may connect their own Gmail instead; then their mail goes from their address. Needs the Google OAuth setup below.
- Not set: nothing is sent. `/send` returns a `mailto:` link and copy text; after you send it yourself, `POST /api/messages/:id/mark-sent` records it (same history/limits).
- Every send is blocked unless: message approved and safety PASS (re-validated at send time), lead not do-not-contact/replied/unsubscribed, address not suppressed, enrolment active, daily limit not reached, and the sender name, sender email and physical address are set in settings. Every email gets a footer (physical address + unsubscribe link) and `List-Unsubscribe` + `List-Unsubscribe-Post` headers. The `[Your name]` placeholder is replaced by the sender name.
- Cron (`/api/cron/run`): for each due enrolment of an active campaign it sends the current step only if that step's message is approved and still passes every guard; if no message exists yet it drafts one (PASS only) as pending for review and never auto-sends unapproved text. After a send the enrolment advances to the next step after its `delay_days`. Replied/unsubscribed/do-not-contact leads stop their enrolments. In mailto mode the cron only drafts.

## API (all under `/api`, JSON, `Authorization: Bearer <supabase access token>` unless noted)
Errors are `{error, details?}`; send/approval guard failures put `{code, validation?, missing?}` in `details` (codes: `not_approved`, `already_sent`, `safety_fail`, `lead_blocked`, `suppressed`, `no_email`, `profile_incomplete`, `daily_limit` (429), `outside_window`, `enrollment_inactive`, `provider_error` (502), `conflict`).

**Leads**
- `GET /leads?q=&status=&stage=&campaign=&sort=[-]created_at|updated_at|name|lead_score|position&page=&page_size=` returns an array; total in the `X-Total-Count` header (without `page` it returns all rows up to 1000). Lead fields include `pipeline_stage` (new|contacted|replied|meeting|won|lost), `position`, `source` (manual|csv), `unsubscribed_at`, `notes`, `tags[]`.
- `POST /leads`, `GET|PUT|DELETE /leads/:id` (PUT accepts `notes`, `tags`; a status change to `replied`/`do_not_contact` stops sequences and adds suppression for DNC).
- `PATCH /leads/:id/stage {stage, position?}` kanban move (moving to `replied` also marks the lead replied). `GET /leads/:id/timeline` merged history + messages. `GET /leads/:id/history`. `POST /leads/:id/replied {content?}` logs a reply and stops sequences. `POST /leads/:id/score`, `POST /leads/score-all`.
- `POST /leads/bulk {ids (<=200), action: delete|status|enroll|score|tag, status?|campaign_id?|tag?, mode?: add|remove}` returns `{done, skipped:[{id, reason}]}`.
- `POST /leads/import/preview {csv, mapping?}` returns `{headers, mapping, sample, total_rows, will_create, duplicates[], duplicate_count, invalid[], invalid_count}`; `POST /leads/import {csv|rows[], mapping?: {name,email,company,job_title,linkedin_url,industry,location,notes: headerName}, onDuplicate?: skip|update, campaign_id?}` returns `{created, updated, skipped, invalid:[{line,error}]}` (plus legacy `imported, failed, errors`). Max 2000 rows; dedupe by lower(email) against existing leads and within the file. `rows[]` accepts already-mapped objects if the client parses the CSV itself.

**Campaigns and sequences**
- `GET|POST /campaigns`, `GET|PUT|DELETE /campaigns/:id` (fields add `status` (read-only here), `send_window_start`/`send_window_end` hours in the user's time zone; both null = no window).
- `GET|PUT /campaigns/:id/steps` (PUT `{steps:[{delay_days, subject_hint?, body_hint?}]}`, 1-5 steps, replaces the list, step 1 delay forced to 0).
- `POST /campaigns/:id/enroll {leadIds[] | filter:{status?,stage?,min_score?}}` returns `{enrolled, skipped:[{id,reason}]}` (max 500; skips no email / DNC / replied / suppressed / already enrolled).
- `POST /campaigns/:id/launch` (needs >=1 step), `POST /campaigns/:id/pause`. `POST /campaigns/:id/generate` creates pending drafts for all steps of active enrolments (max 25 per call; returns `{created, failed_safety, existing, remaining}`; call again while `remaining > 0`).
- `GET /enrollments?campaign=&status=`, `POST /enrollments/:id/stop`.

**Messages**
- v1 routes unchanged: `GET /messages?status=`, `POST /messages/generate`, `GET|PUT /messages/:id`, `/validate`, `/approve`, `/reject`, `/regenerate`, `/mark-sent`. Messages now carry `step_no`, `enrollment_id`, `send_status` (none|queued|sent|failed|bounced), `provider_message_id`, `error`.
- `GET /queue?campaign=&validation=PASS|FAIL&channel=&status=pending|approved` returns messages with `lead`. `POST /messages/approve-bulk {ids<=100}` returns `{approved[], skipped:[{id,reason}]}` (FAIL never approved).
- `POST /messages/:id/send` returns `{mode:'resend', sent:true, message}` or `{mode:'mailto', sent:false, to, subject, body, mailto, copyText}` (then confirm with `/mark-sent`). `/mark-sent` on email runs the same guards (including the daily limit) but never calls the provider.

**Other**
- `GET /replies` recorded inbound replies with `lead`. `GET|POST /suppressions {email, reason?: do_not_contact|bounce}`, `DELETE /suppressions/:id` (unsubscribe/complaint entries cannot be removed).
- `GET /analytics?range=7|30|90` returns `{sent, replies, reply_rate (percent), unsubscribes, funnel:{enrolled,sent,replied,meeting,won}, series:[{date,sent,replies,unsubscribes}]}` (UTC days; funnel is all-time).
- `GET /dashboard` v1 counts plus `pending_review, active_enrollments, emails_sent, replies`.
- `GET|PUT /settings` (`sender_name, sender_email, reply_to, signature, daily_limit 1-200, timezone, physical_address, onboarding_done, full_name, company, role`; GET adds `sent_today`). `GET /email/status` returns `{provider:'resend'|'mailto', ai:'anthropic'|'template', unsubscribe_configured, profile_ready, missing[]}`.
- Public (no JWT): `GET /u/:token` confirmation page, `POST /u/:token` unsubscribes (also the one-click endpoint); `POST /api/webhooks/resend` (Svix signature; handles `email.bounced`, `email.complained`, `email.received`); `GET|POST /api/cron/run` (`Authorization: Bearer $CRON_SECRET`, otherwise 401).

## Frontend (no build step)
Static files in `public/`, vanilla ES modules and CSS, compatible with the CSP in `src/server.js` (no inline scripts, styles or event-handler attributes; dynamic values are applied through the CSSOM).
- `index.html` + `landing/landing.js`: marketing page (the product demo and pricing are illustrative/presentational).
- `auth.html` + `js/auth.js`: sign in / sign up (Supabase Auth; the refresh-token retry lives in `app/api.js`).
- `app/index.html`: app shell, hash router (`#/dashboard`, `#/leads`, `#/pipeline`, `#/campaigns`, `#/queue`, `#/inbox`, `#/analytics`, `#/settings`), command palette (Ctrl/Cmd+K). Views are in `app/views/`.
- `css/`: design tokens (light/dark), base, components, plus landing/app/auth styles. `prefers-reduced-motion` disables animation.
- All rendered data goes through the auto-escaping `html` template tag in `app/ui.js`; `test/static.test.js` forbids raw `innerHTML` elsewhere.
- Try it without Supabase: `npm run dev` (with `SUPABASE_URL`/`SUPABASE_ANON_KEY` unset), then open `/` or `/app/`.
- Pipeline drag-and-drop uses HTML5 drag events (mouse); on touch devices and for keyboard users, use the "Move to" menu on each card.

## How it works
- Leads come from manual entry or CSV import. Scoring is a deterministic keyword match against the audience fields.
- Messages use Claude when `ANTHROPIC_API_KEY` is set; otherwise a fixed template labeled "Template (not AI)".
- Every message is safety-checked (rule-based, plus an LLM review when a key is set). A FAIL result cannot be approved or marked sent; this is enforced server-side, and approve/mark-sent re-validate. Editing re-validates and resets approval to pending.
- One live message per lead and channel (409 on duplicates; reject the old one to regenerate).
- Leads marked `replied` or `do_not_contact` get no new messages or follow-ups.

## Limitations
- **No LinkedIn integration.** No scraping, no API, no automation of LinkedIn. LinkedIn output is copy-ready drafts; you send them yourself and mark them sent. "Discovery" means defining an ICP and scoring leads you add or import (CSV/manual only; no enrichment data source).
- **Payments run in Razorpay test mode only.** No real money moves until live keys are deliberately enabled in code.
- Deliverability is on you: use your own domain with SPF/DKIM/DMARC verified in Resend. No warm-up, and no reputation management beyond suppressing bounces/complaints from the webhook. Cold email carries legal duties (CAN-SPAM, GDPR, CASL); the physical address and unsubscribe link are enforced, but your lawful basis is your responsibility.
- Vercel Hobby crons run at most once a day and functions are limited (~10s on Hobby), so a run processes a capped batch (100 enrolments, 20s budget) and sends are not real time; Pro can run the cron hourly (edit `vercel.json`). **Send windows vs the daily cron:** the cron runs once a day at 09:00 UTC, so a campaign send window only works if that run falls inside the window in the user's time zone; otherwise the step waits for the next day's run (the campaign editor shows a warning). "Send now" in the review queue ignores windows. Daily limits are checked per send without a database lock, so concurrent manual sends could slightly exceed the limit.
- Inbound reply detection needs Resend inbound plus DNS MX setup and matches by `In-Reply-To`/`References` or sender address; otherwise use "mark replied". No open/click tracking by design.
- Safety validation is heuristic and can miss problems or flag harmless text; a human must review every message (approval happens once per step at enrolment, then the cron sends later steps only if they are still PASS and the lead has not replied/unsubscribed).
- Teams exist (organisations, members, invite links, client workspaces); invites are links you share, no email is sent. The Supabase session (including refresh token) is stored in browser localStorage by supabase-js (mitigated by CSP).
- Database behavior is covered by tests against an in-memory stand-in with mocked Resend, not a live Supabase/Resend/Claude. RLS policies, the SQL migration, Svix signature compatibility with real Resend payloads, and the real inbound payload shape need a manual smoke test on a real project.
- A send that crashes mid-flight leaves the message in `send_status = 'queued'`; it can be claimed again after 15 minutes, or reset manually from the review queue ("Reset stuck send"). If the provider had already delivered it, the lead can receive a duplicate.
- A do-not-contact or unsubscribed lead keeps that status through stage moves, replies and webhooks; only an explicit status change (confirmed in the UI) lifts do-not-contact, and an unsubscribe is never lifted. Starting an unsubscribed/DNC email to the same address by other means is blocked by the suppression list.
- A one-off email draft is refused for a lead in an active sequence; the reverse (enrolling a lead that already has a one-off email draft) is not checked.
- Unresolved `[placeholders]` (anything in square brackets) block sending with `placeholder_unresolved`; `[Your name]` is filled from the sender name (or profile full name) when the draft is generated.

## Find people (audience discovery)
**Find people** in the sidebar: describe who you want to reach (and why) in plain language. The AI turns it into targeting, searches public web pages (`ANTHROPIC_API_KEY` with web search, or the local `claude` CLI via `LLM_PROVIDER=claude-cli`), and returns up to 15 people **each with the public source page that shows them**. Select who to add: they become deduped, scored leads (with `source` / `evidence_url`), optionally with a LinkedIn draft each in the Review Queue. Nothing is sent without your approval. Emails and LinkedIn URLs are never guessed: a LinkedIn URL appears only if it was literally on a source page, and without one the lead cannot be sent to on LinkedIn until you add it. Run `supabase/migrations/004_discovery.sql` on existing databases. Groq and the template fallback cannot search the web.


## Tests
- `npm test`: unit/API tests (in-memory database, no network).
- `npm run test:e2e`: headless-Chromium end-to-end run of the real UI against the demo seed (landing, every page, sponsors, pitch approval, document generation, deal room, marketplace, pricing, Gmail mock connect, admin metrics, no console errors).

