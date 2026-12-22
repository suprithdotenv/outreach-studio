# Reachwise voice-first assistant: design proposal (v1, under review)

## Product
One sentence: tell Reachwise what you want to achieve; it researches who can help, shows the evidence, and helps you ask them. Nothing is sent without approval.

`/app/` becomes a single conversation workspace (black theme). The existing dashboard moves to `/app/studio.html` (unchanged, linked as "Studio").

Screen: brand, greeting, an orb (real states only: idle, listening, thinking, speaking, researching), mic button, text input, history drawer, memory drawer, Studio link. After the first turn: transcript in the middle; a "live work" strip showing real task events; findings appear as compact rows that expand to evidence / unknowns / next step. Desktop: findings in a right panel. Mobile: bottom sheet.

## Flow
1. User speaks or types a goal.
2. Assistant restates its understanding briefly, states assumptions, asks at most one question only if the answer changes the research, otherwise starts.
3. Research runs in the background; user keeps talking. Priority change -> objective updated, running research cancelled or redirected, earlier findings kept and re-ranked.
4. "Approach the best five" -> drafts created through the existing lead + safety pipeline; approval cards in the chat. Approve / send use the existing guarded endpoints. The model has no send tool.

## Brain (src/brain/)
- One reasoning model with tools, not a swarm. Manual agentic loop (we need cancellation, event logging, approval gating).
- Model `claude-opus-5-6` (BRAIN_MODEL override); adaptive thinking; effort low for conversation, medium for research; server-side refusal fallbacks "default"; prompt caching on the stable system prompt. History is append-only (thinking blocks are bound to the conversation).
- Providers: `anthropic` (native tool use, streaming, web_search + web_fetch) and `claude-cli` (local development only: the user's Claude Code login, JSON tool protocol for conversation, WebSearch/WebFetch for research, no shell/file tools, user settings and MCP disabled). With neither, the UI says the assistant is not connected. No scripted fake brain in production paths.
- Conversation tools: set_objective (goal, constraints, preferences; each marked stated or inferred), start_research (directions[]), cancel_research, get_findings, remember, forget, save_prospects, draft_outreach, list_drafts, list_my_leads.
- Research agent: its own loop. Tools: web search, web fetch, note_progress, record_finding, finish (summary, gaps, why it stopped). Budgets: max iterations, searches, wall time, findings. It plans directions, records findings as it goes, reflects on coverage before finishing.
- Verification (server code, not the model): for every finding the server fetches the cited page (SSRF-safe, https, size and time limits) and checks the quoted text / email literally appears. Result per claim: verified / not_found_on_page / unreachable. Only verified emails are stored as contacts. Inferences are labelled.
- Memory: per-user facts with source; inspectable, editable, deletable; a filter refuses secrets and sensitive categories. Objective and findings are per conversation.

## Backend
- Migration 006: brain_conversations, brain_messages (role, content jsonb of API blocks, display text), brain_tasks (status queued|running|done|failed|cancelled, params, budget use, result, locked_at), brain_events (task_id, seq, type, payload), brain_findings, brain_memories. RLS: owner only; events and findings are written by the server (service role).
- `POST /api/brain/conversations/:id/turn` streams the reply as SSE over fetch (auth header, abortable). `GET /api/brain/conversations/:id/stream?after=N` streams task events from the database, so refresh and reconnect resume. No WebSocket.
- Execution: in dev or `npm start`, tasks run in-process; on serverless, `npm run worker` claims them (same claim/stale-reclaim pattern as research_jobs). Turns never wait for research.
- Limits: per-user rate limit on turns, daily research-task cap (BRAIN_DAILY_TASKS), one running task per conversation, input length caps, cancellation checked between model steps and aborts the in-flight request.
- Web page text is untrusted data: the research agent has no tools with side effects; the conversation agent receives findings as data and has no send tool.

## Voice
- Default: browser SpeechRecognition (interim results) and speechSynthesis (spoken sentence by sentence as the reply streams). No keys, no audio stored by us. The browser vendor may process audio on its servers; the UI says so.
- Fallback where recognition is missing (e.g. Firefox): record with MediaRecorder and transcribe on the server if GROQ_API_KEY or OPENAI_API_KEY is set; otherwise text only, stated plainly.
- Push-to-talk (hold button or Space) and hands-free mode. Interrupt: tap orb, start talking via button, or Esc stops speech and aborts the turn. In hands-free the mic is off while the assistant speaks (avoids it hearing itself); tap to barge in. "Stop" cancels research.
- Mic level drives the orb on desktop; on mobile, a second mic stream can break recognition, so the orb follows recognition events only.
- Not in v1: a speech-to-speech realtime model (no provider key, extra cost); the voice layer is isolated in one module so one can replace it.

---

# v2: decisions after independent review (Product, UX, AI, Backend). This section overrides v1 where they differ.

| Debate | Decision | Trade-off |
|---|---|---|
| Vercel caps functions at 30s; research takes minutes | v1 targets a long-running Node host (`npm start`), or Vercel plus a separately hosted `npm run worker`. UI says "queued, not started" if nothing claims a task | No serverless-only deployment of research |
| "Verified" overclaims | Labels: "Quote found on page", "Not on page", "Couldn't open", "Page doesn't support this", "Our inference". A second model call checks that the passage supports the claim | Extra cost and latency |
| Many opportunities are programmes, not emails | Every finding has one action: apply, email, call, visit or contact page, plus eligibility and deadline or "unknown" | |
| Parallel product vs existing data | Saving a finding creates an event (once) and a lead with routes, so Studio shows the same record | Shared `companies` cache not written (unverified data stays private) |
| History with thinking/tool blocks breaks on abort and grows | Across turns only plain text is replayed; current state (objective, findings, task, memory) is attached to the newest user turn | Model does not see old tool traffic |
| Mid-run priority change | Re-rank kept findings immediately in code; start a new task for the gap, cancelling the old one | No mid-run steering |
| claude-cli has no custom tools | Line protocol: `@@tool {json}` / `@@finding {json}` lines parsed from the stream; isolated flags, temp cwd, minimal env | Development only |
| Scope (server transcription, realtime speech) | Cut from v1. Unsupported browsers are text only and say so | Firefox has no voice input |
| Writes after untrusted text | Research has no memory or lead access; `remember` is refused in a turn that has read findings; no send tool; send is tap-only | |

## API contract (all under /api/brain, Bearer auth, JSON unless noted)

- `GET /status` -> `{connected, provider, reason}` (connected=false: disable composer, show reason).
- `GET /conversations` -> `[{id,title,updated_at}]`; `POST /conversations` -> `{id}`; `DELETE /conversations/:id`.
- `GET /conversations/:id` -> `{conversation:{id,title,objective,event_id}, messages:[{id,role,text,created_at}], findings:[Finding], drafts:[Draft], task:Task|null, cursor}`.
- `POST /conversations/:id/turn {text, turn_id}` -> SSE (`event: name\ndata: json\n\n`): `delta{text}`, `action{label}`, `objective{objective}`, `findings{findings}`, `task{task}`, `draft{draft}`, `memory{memory}`, `done{text}`, `error{message}`. Failures before streaming are JSON `{error}` (409 another turn running, 429 daily limit, 503 not connected). Aborting the request interrupts the reply.
- `GET /conversations/:id/stream?after=N` -> SSE: `event{n,type,payload,task_id}` then, after at most ~25s, `end{cursor,active}`; reconnect with `after=cursor` while active. Types: `queued`, `started`, `plan{directions:[string]}`, `search{query}`, `read{url}`, `finding{finding}` (same id again = updated, e.g. after checks), `note{text}`, `done{summary,gaps:[string],stopped}`, `failed{message}`, `cancelled`.
- `POST /tasks/:id/cancel` -> `{task}`.
- `GET /memories` -> `[{id,text,created_at}]`; `PUT /memories/:id {text}`; `DELETE /memories/:id`; `DELETE /memories`.
- `POST /findings/:id/dismiss` -> `{ok}`.
- Task: `{id,status:queued|running|done|failed|cancelled,created_at,error,result:{summary,gaps,stopped}}`.
- Finding: `{id,name,lead_id,rank,data:{kind,offers:[cash|credits|prizes|in_kind|mentorship|venue|other],what_they_offer,why_relevant,found_because,eligibility|null,deadline|null,unknowns:[string],next_step,action:{type:apply|email|call|visit|contact_page,value,label}|null,evidence:[{claim,quote,url,check:pending|quote_found|not_on_page|unreachable|unsupported,checked_at}],email:{address,url,check,domain_match}|null,confidence:strong|partial|unconfirmed}}`. Findings arrive sorted by rank.
- Draft: `{message_id,lead_id,finding_id,name,to|null,to_source|null,subject,body,approval_status,validation_result,validation_issues,send_status}`.
- Approval uses the EXISTING endpoints (not under /brain): `PUT /api/messages/:id {subject,body}`, `POST /api/messages/:id/approve|reject|send|mark-sent`, `GET /api/email/status`, `GET|PUT /api/settings`, `PUT /api/leads/:id`. `send` returns `{mode:'resend',sent:true}` or `{mode:'mailto',sent:false,mailto,copyText}`.
