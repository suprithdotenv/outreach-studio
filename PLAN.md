# PLAN - AI Lead Discovery & Outreach MVP

State: src/ has config, http, validate, memdb, supabase, middleware/auth, services/{scoring,csv,safety,llm,templates} (written, unverified; review before building on them). No routes, server.js, schema, public/, tests, or README yet.

## Layout
```
package.json  .env.example  .gitignore  README.md
src/server.js            # express app, serves public/, mounts /api, exports app (listen only when run directly)
src/routes/{dashboard,leads,campaigns,messages,followups}.js
src/memdb.js             # in-memory db used by tests only (no network)
supabase/schema.sql
public/{index.html,login.html,css/app.css,js/{api,app,views}.js}
test/*.test.js           # node:test + supertest; LLM and db mocked
```
GET /api/config returns only public Supabase URL + anon key (browser login). Service-role key never used.

## API (/api; JWT required except health/config)
- GET /health, /config
- GET /dashboard: counts leads, qualified, generated, approved, sent, followups pending
- GET/POST /leads; GET/PUT/DELETE /leads/:id; POST /leads/import (CSV text); POST /leads/:id/score; POST /leads/score-all; GET /leads/:id/history
- GET/POST /campaigns; PUT/DELETE /campaigns/:id (ICP: industry, company_type, job_title, location, description)
- POST /messages/generate {lead_id, campaign_id, channel linkedin|email}; GET /messages?status=; GET/PUT /messages/:id (PUT revalidates, resets to pending)
- POST /messages/:id/validate | approve (400 if FAIL) | reject | regenerate | mark-sent (approved only)
- GET /followups; POST /followups/generate {lead_id}; POST /followups/:id/mark-sent | skip

## Tables (UUID PK, created_at/updated_at, RLS user_id = auth.uid())
- profiles(id = auth.users.id, full_name, company, role); signup trigger
- campaigns(user_id, name, industry, company_type, job_title, location, icp_description)
- leads(user_id, campaign_id?, name, email, company, job_title, linkedin_url, industry, location, lead_score, status enum; unique(user_id,email) where email not null)
- generated_messages(user_id, lead_id, campaign_id, channel, subject, body, provider anthropic|template, validation_result, severity, issues jsonb, explanation, suggestion, approval_status pending|approved|rejected|sent, sent_at; partial unique lead+channel where not rejected)
- outreach_history(user_id, lead_id, message_id?, channel, direction, content, event)
- follow_ups(user_id, lead_id, message_id, status pending|sent|skipped, suggested_message, next_action, due_at)
Indexes on user_id, lead_id, status.

## Tasks
Backend
- [ ] package.json scripts start/test; verify deps (express, supabase-js, anthropic sdk, dotenv, supertest)
- [ ] Review existing src files; fix gaps
- [ ] server.js, error handler, /config, /health
- [ ] Routes with rules: FAIL cannot approve; edit resets approval; duplicate lead+channel gives 409; do_not_contact blocked from generate/follow-up; replied blocked from follow-up; mark-sent writes outreach_history
- [ ] Server-side input validation on every write
- [ ] Tests covering acceptance checks
Supabase
- [ ] schema.sql: tables, indexes, RLS on all tables, profile trigger
Frontend
- [ ] Login/signup (Supabase JS via CDN), token storage, api.js wrapper
- [ ] Views: Dashboard, Leads (table, add/edit/delete, CSV import, score), Campaigns/ICP, Messages (preview cards, validation badge, edit/approve/reject/regenerate/mark sent), Follow-ups with history
- [ ] Escape all user content; responsive CSS; status badges; fallback labeled "Template (not AI)"
Docs
- [ ] README (setup, env, Supabase steps, limitations); commit

## Acceptance checks (Testing Agent)
1. `npm start` serves UI; `npm test` passes with no network or keys.
2. Missing JWT gives 401; invalid input gives 400.
3. Dashboard counts match data.
4. CSV import adds valid rows and reports bad rows.
5. Abusive, threatening or misleading message gives FAIL; approve returns 400.
6. Editing an approved message revalidates and sets pending.
7. Duplicate generate for same lead+channel gives 409.
8. do_not_contact or replied lead gets no follow-up.
9. Without ANTHROPIC_API_KEY output is labeled template; no invented personal facts.
10. XSS payload in lead name renders as text; no secrets in git; .env ignored.

## Risks / limitations
- No LinkedIn API or scraping: leads are manual/CSV; "discovery" = ICP definition + scoring.
- App never sends; "mark sent" records a human send.
- Safety check is heuristic (+ optional LLM), not a guarantee. Scoring is keyword-based.
- Needs a user-created Supabase project; DB paths tested against memdb/mocks, not a live DB.
