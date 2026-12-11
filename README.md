# Outreach Studio (MVP)

Define a target audience (ICP), manage leads, generate personalized LinkedIn messages and cold emails, run safety validation, approve/edit/reject, and track follow-ups. Express API + vanilla JS frontend + Supabase (Postgres + Auth).

## Setup
1. `npm install`
2. Create a Supabase project, then run `supabase/schema.sql` in the SQL editor (tables, indexes, RLS, signup trigger).
3. `cp .env.example .env` and fill `SUPABASE_URL` and `SUPABASE_ANON_KEY` (anon key only; the service-role key is never used). Optionally set `ANTHROPIC_API_KEY` (default model `claude-sonnet-5-5`, override with `ANTHROPIC_MODEL`).
4. `npm start`, open http://localhost:3000, create an account on the sign-in page.
5. `npm test`

The browser sends the user's Supabase JWT to `/api`; the server forwards it to Supabase so Row Level Security applies per user. If email confirmation is on in your Supabase project, confirm the email before signing in.

## Dev mode
Opt-in only: set `DEV_MODE=1` (e.g. `npm run dev`) with the Supabase vars unset. Data is in memory (lost on restart) and **any bearer token is accepted as one shared local user**. Without Supabase config and without `DEV_MODE=1`, `/api` returns 503 (except `/api/health`, `/api/config`). Dev mode is never enabled when `NODE_ENV=production` or on Vercel.

## Deploy to Vercel
1. Run `supabase/schema.sql` in your Supabase project (SQL editor).
2. Push the repo and import it in Vercel (framework preset: Other; no build command).
3. Set environment variables: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, optionally `ANTHROPIC_API_KEY` (and `ANTHROPIC_MODEL`). Do not set `DEV_MODE`. Never add the service-role key.
4. Deploy. `vercel.json` rewrites `/api/*` to the serverless function `api/index.js` (the Express app); `public/` is served statically.
5. In Supabase Auth settings, set the Site URL / redirect URLs to your Vercel domain.

The browser gets `SUPABASE_URL` and the anon key from `/api/config` (no token needed); the anon key is public by design and protected by RLS. The Supabase browser library is vendored at `public/vendor/` (no third-party script CDN). A CSP and other security headers are set in `src/server.js`; `connect-src` allows your Supabase origin from `SUPABASE_URL`.

Rate limiting (60 requests/minute per user, override with `RATE_LIMIT_MAX`) applies to generate, regenerate, validate and CSV import. It is in-memory per serverless instance, so it is best-effort on Vercel, not a global limit.

## How it works
- Leads come from manual entry or CSV import. Scoring is a deterministic keyword match against the audience fields.
- Messages use Claude when `ANTHROPIC_API_KEY` is set; otherwise a fixed template labeled "Template (not AI)".
- Every message is safety-checked (rule-based, plus an LLM review when a key is set). A FAIL result cannot be approved or marked sent; this is enforced server-side, and approve/mark-sent re-validate. Editing re-validates and resets approval to pending.
- One live message per lead and channel (409 on duplicates; reject the old one to regenerate).
- Leads marked `replied` or `do_not_contact` get no new messages or follow-ups.

## Limitations
- **No LinkedIn integration.** No scraping, no API, no automation of LinkedIn. "Discovery" means defining an ICP and scoring leads you add or import.
- **The app never sends anything.** You send messages yourself; "Mark as sent" only records it.
- Safety validation is heuristic and can miss problems or flag harmless text; a human must review every message.
- Scoring is keyword overlap, not machine learning.
- The Supabase session (including refresh token) is stored in browser localStorage by supabase-js and refreshed automatically; this is readable by any script on the page (mitigated by CSP).
- Messages for a lead marked replied/do-not-contact are not auto-rejected; the server blocks approve/send and the UI hides "Mark as sent".
- `score-all` still overwrites manual scores; reviewer attribution (`reviewed_by`) is not recorded.
- Database behavior is covered by tests against an in-memory stand-in, not a live Supabase instance.
