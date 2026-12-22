# Local-first voice: decisions (2026-12-22)

## Why the app needed an API key
Voice never did. It used the browser's `SpeechRecognition` and `speechSynthesis`, which need no key, although
Chrome sends recognition audio to Google and nothing works offline. The key was for **reasoning** (conversation,
drafting, the evidence "judge") and for **research**, which uses Anthropic's hosted web search and fetch.

## Decision
A small Python service (`voice/`) does everything about sound on this machine. The Node app keeps the reasoning,
tools, memory, research and approvals. They meet at one seam, so either side can be replaced.

```
browser mic ─PCM16/16k─► voice service: Silero VAD → faster-whisper ──transcript──► browser ──► /api/brain turn
speaker ◄──audio chunks── Kokoro ◄── sentence chunker ◄──reply deltas── browser ◄──SSE── Node (Ollama | Claude)
```
The desktop companion (`reachwise_voice.local`) is the same `Session` with the computer's own mic and speaker,
calling the API directly.

## Comparison
Published figures and licences as researched on 2026-12-22; "measured" rows are in `voice/bench/`.

| Component | Choice | Why | Not chosen |
|---|---|---|---|
| Pipeline | own session loop (~200 lines) | the tool loop and approvals already live in Node | Hugging Face speech-to-speech (Apache-2.0): has barge-in and tools, but its defaults plan for about 24 GB VRAM and it wants to own the LLM loop. Worth revisiting. |
| VAD | Silero (MIT), ONNX on CPU | under 1 ms per frame, no PyTorch | |
| Recognition, GPU | faster-whisper `small.en` (MIT) | measured 4.6% WER, 163 ms, 388 MiB VRAM | large-v3-turbo: 5.6%, 375 ms, 964 MiB. distil-large-v3 and base.en: poor on this set; base.en loops with a vocabulary prompt. whisper.cpp: same models, no gain for a Python host. |
| Recognition, CPU | Parakeet TDT 0.6B v3 (CC-BY-4.0), sherpa-onnx | 0.84 s per phrase on the i5; Whisper small.en on CPU takes 4.2 s | but it cannot be biased: 56% term accuracy |
| Synthesis | Kokoro-82M int8 (Apache-2.0) on CPU | natural, leaves VRAM for the models; cancels between chunks | Piper (GPL-3.0, per-voice licences) |
| Wake phrase | transcribe locally, match the text | no "Hey Reachwise" model exists | openWakeWord: pretrained models are non-commercial and it does not install cleanly on 3.12. livekit-wakeword (Apache-2.0): promising, but training needs a LiveKit Cloud account. |
| Local reasoning | Ollama `qwen3.5:4b` (Apache-2.0) | calls tools, fits beside Whisper on 6 GB | |
| Echo | browser `echoCancellation` | built in | companion: ignores the mic while speaking unless `--barge-in` (use headphones or PipeWire echo-cancel) |

## What is local, and what is not
| | Local-only (`LLM_PROVIDER=ollama`) | Default (`claude-cli` / Anthropic) |
|---|---|---|
| Audio | never leaves the machine | never leaves the machine |
| Conversation text | stays | sent to Anthropic |
| Web research | **off** (no local web search). `BRAIN_RESEARCH_PROVIDER` turns it on, which sends the objective to that provider | on |
| Drafting and message review | a labelled fixed template; cloud keys are ignored in this mode | the configured provider |

## Socket protocol (`ws://127.0.0.1:8791`, app origin only)
Client to service: binary PCM16 frames; `settings{wake}`, `reply_delta{turn,text}`, `reply_end{turn}`, `say{text}`,
`interrupt`, `played`. Service to client: `ready`, `state`, `partial`, `transcript{turn,text,confidence,unsure}`,
`wake`, `audio{rate}` followed by a binary chunk, `stop_audio{reason}`, `metric`, `error`.

## Known gaps from review
- Any local program can connect to the voice socket (it can forge the Origin header); at most two at a time, no token.
- With the wake phrase on, background talk that is loud enough still stops a reply. It is not acted on, but a
  correction made over a reply more than 12 s after the wake phrase needs the phrase again.
- In local-only mode the studio's own research also has no cloud provider, so it shows demo data.
- A pause longer than the silence window before recognition finishes joins both parts; a later one starts a new turn.

## Not built
Tauri/Electron shell, global shortcut, tray indicator, autostart, computer control, Google and LinkedIn account
connections, Windows and macOS testing, streaming recognition (partials re-transcribe the growing utterance).
