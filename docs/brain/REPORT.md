# Voice-first assistant: delivery report (2026-12-22)

## 1. Architecture
Express API, vanilla JS frontend, Supabase (in-memory stand-in locally). New: `src/brain/` and `/app/`. The previous dashboard is unchanged in behaviour at `/app/studio.html`; old `#/` bookmarks redirect there.

## 2. Product changes
One conversation instead of a dashboard: state a goal by voice or text, research runs in the background, findings show evidence and one next step, priorities can change mid-way, drafts need a tap to approve and another to send.

## 3. Files
New: `src/brain/{conversation,findings,model,research,store,tasks,verify}.js`, `src/routes/brain.js`, `public/app/index.html`, `public/app/assistant/*`, `public/css/voice.css`, `supabase/migrations/006_assistant.sql`, `test/brain.test.js`, `docs/brain/*`.
Changed: `server.js`, `memdb.js`, `services/{llm,safety,templates}.js`, `scripts/worker.js`, `app/{api,main}.js`, `views/team.js`, `vercel.json`, `package.json` (SDK 1.24, `dev:assistant`), `.env.example`, `README.md`, `e2e/ui.e2e.js`; old `app/index.html` moved to `app/studio.html`.

## 4. Voice
Browser SpeechRecognition and speechSynthesis. Tap to talk, hold Space, optional hands-free (mic off while speaking), 1.5s undo, stop controls, spoken replies for spoken turns by default. No server transcription and no speech-to-speech model: unsupported browsers are text only.

## 5. Cognitive architecture
A conversation loop with tools (objective, research control, drafting, memory) and a separate research loop (plan, search, read, record, finish). The server, not the model, marks evidence: it re-fetches each page, matches the quote, asks a second call whether the passage supports the claim and fits the goal, and offers an action only if it saw the address, number or link. The spoken research summary is built from those checks. Cross-turn history is plain text plus a current-state block.

## 6. Providers
Anthropic Messages API (`claude-opus-5-6`, web search and fetch) or, for local development, the `claude` CLI.

## 7. Environment
`ANTHROPIC_API_KEY` (or `LLM_PROVIDER=claude-cli` locally), `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`; optional `BRAIN_MODEL`, `BRAIN_DAILY_TURNS`, `BRAIN_DAILY_TASKS`, `BRAIN_GLOBAL_DAILY_TURNS`, `BRAIN_GLOBAL_DAILY_TASKS`, `BRAIN_INLINE`, `BRAIN_CONCURRENCY`.

## 8. Database
`006_assistant.sql` adds seven `brain_*` tables with RLS and tightens `research_jobs` inserts. Not yet run against any real database.

## 9. Tests
`npm test`: 153 pass. Browser suite for the old dashboard: 16 pass (run from a copy without `.env`, with installed Chrome; `npm run test:e2e` needs `npx playwright install chromium` here). Live research runs through the CLI provider completed with real pages.

## 10. Security findings (fixed)
Microphone blocked by header; CLI loaded user settings; stalled gzip page hung research; hostile HTML blocked the server; unverified phone numbers and links offered as actions; users could write unbounded model input directly to the database; a `research_jobs` insert could name another tenant's event.

## 11. Mobile
Checked in Chrome at 390x844, 375x667, 390x500 and 844x390 with simulated speech. No real phone, iOS or real microphone was used.

## 12. Independent reviews
Separate agents: Product, UX, AI and Backend architects reviewed the design (`DESIGN.md` v2 records the decisions). An implementation agent built the frontend. UX reviewed the built screens (7 findings, fixed). A QA critic rejected the first build (14 findings: 4 critical), then approved the fixed build with 5 lower-severity items, fixed afterwards with tests but not re-reviewed.

## 13. Remaining limitations
- Never run: real Supabase/RLS, the Anthropic API path, a separate worker, Vercel, real email sending, real speech audio, screen readers.
- Research needs a long-running host; on Vercel alone it does not run.
- First finding takes about a minute, a run two to three; CLI replies take about 10s to finish.
- A confirmed quote is not a guarantee; eligibility, deadline and suggested next step are labelled unchecked.
- Assistant usage is capped per day but not charged against plan credits.
- CSV import is an attach button; sequences, follow-ups and analytics stay in the studio.
- No retention or purge job for conversations.

## 14. Deployment
1. Run `supabase/migrations/006_assistant.sql` (after 005) on a staging project.
2. Set the variables above; host `npm start` on a long-running Node server over HTTPS.
3. Smoke test on staging: sign in, one conversation, one research run, approve and send one draft to yourself, then check a second account cannot open the first one's conversation.
4. Test voice on a real Android phone and iPhone.
