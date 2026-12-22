# PLAN v3: Reachwise sponsorship agent, full-product MVP

Source: `docs/Reachwise startup plan.pdf`. Old v2 plan: `docs/PLAN-v2-archive.md`.
Scope (changed by the owner): every module of the product exists and works end to end in a basic form on mocks. Depth comes later. No stopping between items.

## Rules
Human approval before every send. Safety validator at draft and at send time (FAIL never approved/sent). Existing guards stay: unsubscribe, suppression, daily limit, send window, cron. No LinkedIn automation or scraping (drafts to copy only). No guessed personal emails. No fake data shown as real: seed data and mocks are labelled. Secrets only in `.env` (names in `.env.example`). Stack unchanged: Express, vanilla JS, Supabase, memdb tests. External services sit behind interfaces with mocks: LLM/web search, Places, email verification, Gmail, Resend, Razorpay, PDF renderer, storage. Commit author: suprithdotenv, no co-author line, no push. `npm test` green after every commit.

## Build order (one commit each)
1. Remove the LinkedIn auto-sender; baseline commit of the existing uncommitted v2/discovery work.
2. Migration `005_sponsorship.sql` (all new tables, RLS). Organisations + members (owner|member), workspaces (agency clients). Memdb gains the new tables and org-aware ownership.
3. Brief builder: chat turns -> `event_profiles`; segment presets club, fest, community/sports, NGO, creator, agency, startup partnership. City is a setting (default Bangalore).
4. Research agent: `research_jobs` queue, `scripts/worker.js` (`npm run worker`), shared `companies` (tier, city, evidence, sources, routes), web-search + Places adapter, mock source.
5. Matching engine: capacity, willingness, reply scores, expected value, portfolio picker, reasons with source links, corrections (wrong tier, closed, great).
6. Contact routes + verification: forms/pages first, published emails, per-route confidence, MX-check fallback labelled lower confidence.
7. Pitch writer: grounded on fact IDs, retrieval of past replied emails, reviewer pass, safety check, tone presets, walk-in and phone scripts.
8. Document kit: tiered deck PDF, one-pager, agreement template, NGO/CSR pack, creator media kit; per-sponsor attach choice. Dependency-free PDF writer.
9. Sending: Gmail OAuth (default, mocked), Resend, mailto; attachments; follow-ups stop on reply; existing guards.
10. Deal room: per-event pipeline researched -> contacted -> replied -> negotiating -> confirmed -> paid -> delivered, suggested replies, team access via org membership.
11. Deliverables tracker + auto-built sponsor report (photos, attendance, reach) as PDF and shareable token link.
12. Memory and handover: carry last event's sponsors, notes, outcomes into a new event or to a new committee.
13. Marketplace: public "open to sponsor" business profile with signup, brand inbox of matched proposals, discovery includes open-to-sponsor businesses.
14. Plans and limits (Free/Club/Fest-Organiser/Agency), research credits, pricing page, Razorpay test-mode checkout behind keys, manual plan switch in dev.
15. ML readiness: `outreach_events` logging, admin metrics page, `scripts/ml/` export + baseline trainer. No fine-tuning.
16. Landing + onboarding for the new positioning; UI polish, review, tests, README, final report.

## Mocks vs real
Real in dev: Express API, memdb, template + claude-cli/Groq/Anthropic LLM when configured. Mocked behind interfaces (switch by env): web search/research (`RESEARCH_MOCK`), Places, email verification, Gmail, Razorpay, Resend. Setup steps for each go in the README.

## Acceptance
All routes covered by memdb tests; RLS shapes tested (user A cannot see user B; org member can see org rows); FAIL drafts blocked; guards block sends; mock research returns Bangalore prospects with sources; `npm run dev` runs the full flow with labelled Bangalore seed data (club, fest, NGO, agency, open-to-sponsor businesses).

## Status (all 16 items built, each as its own commit)
Built and covered by tests on mocks: every item above. Not verified against live services: migration 005 and RLS on a real Postgres, live LLM/web-search research, real Gmail/Razorpay/Places/ZeroBounce calls (adapters and signature checks are tested with mocks and fake fetch). See the README for env vars and setup, and the final report for the production-readiness checklist.
