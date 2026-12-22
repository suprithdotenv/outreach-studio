# Measurements (2026-12-22, i5-13420H, RTX 4050 Laptop 6 GB)

**Read first:** all speech is synthetic (Kokoro, espeak). The "Hindi accent" voices are only a proxy; nothing here
measures real Indian English, a real microphone or a real room. The vocabulary and wake greetings were chosen using
these same phrases, so those scores are optimistic. 16 phrases x 8 conditions = 128 clips.

| Recogniser | WER % | Terms % | p50 ms | VRAM MiB |
|---|---|---|---|---|
| small.en + vocabulary prompt (chosen) | 4.6 | 91.8 | 163 | 388 |
| small.en, no vocabulary | 15.7 | 58.7 | 136 | 388 |
| large-v3-turbo + vocabulary | 5.6 | 90.4 | 375 | 964 |
| large-v3-turbo, none | 15.8 | 56.7 | 339 | 964 |
| distil-large-v3, none | 24.9 | 43.8 | 324 | 932 |
| base.en, none | 27.3 | 42.8 | 132 | 228 |
| base.en + vocabulary prompt | 33.3 | 84.1 | | |
| Parakeet v3, CPU (alias fixes only) | 16.7 | 56.2 | 838 | 0 |

The vocabulary-method comparison and base.en with a prompt came from one-off scripts; only the runs in `results/`
can be reproduced from this repo, and neither can the browser end-to-end timings below.

Vocabulary method on small.en: prompt 4.6% WER; prompt+hotwords 5.8%; hotwords 13.0%; alias fixes only 14.0%.
small.en on CPU: 4.2 s per phrase. Resident memory of one engine: about 1.2 GB.

Wake phrase: 47/48 activations; 0 false in 96 near-miss clips and 128 ordinary clips.
Barge-in: playback is ordered to stop 221 ms (median, max 241) after speech starts, 12 trials, clean and 20 dB noise. This counts audio samples up to the stop order: it excludes
capture, transport and speaker latency, and there is no echo.

End to end in Chrome with a recorded microphone, local reasoning, desktop and phone sizes:
speech end to transcript 0.64 s silence window + 0.16-0.24 s; transcript to first audio 3.9-7.7 s, almost all of it
the 4B model writing a tool call before speaking (0.55 s to first words when it calls none).
