# Reachwise: progress and handover (2026-12-22)

Start here in a new session. Details live in `docs/` and `voice/`.

## The goal
Turn Reachwise from a sponsorship dashboard into a voice-first assistant: say what you want, it researches, explains
with evidence, adapts when you interrupt, and drafts messages that only you can approve and send.

## Where things stand
| Area | State |
|---|---|
| Assistant web app (`/app/`) | works locally; old dashboard kept at `/app/studio.html` |
| Background research with server-checked evidence | works with the `claude` CLI; Anthropic API path only tested with fakes |
| Local voice engine (`voice/`) | works end to end with a recorded file as the microphone |
| Fully local reasoning (Ollama `qwen3.5:4b`) | conversation works; no web research |
| Desktop companion (`reachwise_voice.local`) | terminal prototype, not tried with a real microphone |
| **Real microphone and speakers** | **not verified**: the owner was about to test |
| Real Supabase, migration `006`, Vercel, email sending | never run |

Last test run: `npm test` 157 pass, voice tests 19 pass, old-dashboard browser suite 16 pass.

## Run it (Linux)
```sh
npm install
voice/setup.sh                                               # once; needs uv
cd voice && .venv/bin/python -m reachwise_voice.server       # terminal 1, ws://127.0.0.1:8791
npm run dev:assistant                                        # terminal 2, http://localhost:3000/app/
```
`dev:assistant` uses your `claude` CLI login and in-memory data (lost on restart), with no real login, so the server
listens on this computer only. Fully local reasoning: see `voice/README.md`.

## Map
| Path | What it is |
|---|---|
| `src/brain/` | conversation loop and tools, research agent, evidence checks, task runner, model providers |
| `src/routes/brain.js` | assistant API (SSE turns, tasks, findings, memory) |
| `public/app/assistant/` | web interface; `local-voice.js` talks to the voice service |
| `voice/reachwise_voice/` | `session.py` (turns, barge-in), `stt.py`, `tts.py`, `vad.py`, `wake.py`, `server.py`, `local.py` |
| `voice/vocabulary.txt` | names and technical terms the recogniser should expect; edit and restart |
| `voice/bench/` | benchmarks and results |
| `supabase/migrations/006_assistant.sql` | assistant tables and RLS; also closes a cross-tenant insert in 005 |
| `docs/brain/DESIGN.md`, `REPORT.md` | assistant design, review decisions, first delivery report |
| `docs/voice/ARCHITECTURE.md` | why local voice, component comparison, socket protocol, known gaps |

## Measured (synthetic speech only, i5-13420H, RTX 4050 6 GB)
- `small.en` with a vocabulary prompt: 4.6% word error, 91.8% of terms, 163 ms. Without vocabulary: 15.7% and 58.7%.
- Do not add faster-whisper `hotwords` (worse), and do not use `base.en` with a prompt (it loops).
- CPU only: Parakeet, 0.84 s per phrase, but only 56% of terms.
- Barge-in detected 221 ms after speech starts (excludes mic and speaker latency).
- Wake phrase 47/48, no false activations in 224 other clips.
- Start of spoken reply after transcription: about 3-4 s with Claude, 3-8 s local.
- The vocabulary and wake greetings were tuned on the test phrases, so these are optimistic.

## Known gaps and risks
- Any local program can open the voice socket (no token; limited to two clients).
- With the wake phrase on, background talk can cut off a reply.
- The local model often writes a tool call before speaking, which is where the delay comes from.
- The last fixes from the voice review have tests but were not re-reviewed by an independent agent.
- Research takes 2-3 minutes and needs a long-running host; it will not run on Vercel alone.
- Assistant use is capped per day but not charged against plan credits. No conversation retention job.

## Next, in order
1. Act on the owner's microphone test (accuracy with their accent, self-interruption through speakers, latency).
2. Record real Indian-English samples and re-run the benchmark; tune the vocabulary on separate phrases.
3. Run `006_assistant.sql` on a staging Supabase project; smoke test with two accounts (isolation).
4. Cut reply latency: get speech out before tool calls.
5. Add a per-run token to the voice socket.
6. Train a real "Hey Reachwise" wake model (livekit-wakeword needs a LiveKit Cloud account).
7. Desktop app shell (Tauri): tray, mute indicator, global shortcut.
8. Google OAuth (Gmail, Calendar) with revocation; LinkedIn stays draft-and-open, no automation.
9. Permission-controlled computer actions. Not started.

## Rules the owner has set
- No Claude co-author or "Generated with" lines in commits or pull requests.
- Commit and push only when asked.
- Nothing is sent to anyone without the owner's tap; keep suppression and unsubscribe safeguards.
- Never invent companies, people, contacts or relationships; never expose keys in frontend code.
- No mandatory paid voice API: local voice must be a genuine working mode; cloud stays optional.
- `.env` points at a real database: do not print it or run migrations against it without asking.
- Do not claim something works until it has been tested.
