# Reachwise local voice (Linux)

Needs [uv](https://docs.astral.sh/uv/). An NVIDIA GPU is optional. For local reasoning, [Ollama](https://ollama.com).

    voice/setup.sh                       # venv and models, inside voice/ (several GB with the CUDA libraries)
    cd voice && .venv/bin/python -m reachwise_voice.server          # terminal 1
    npm run dev:assistant                                           # terminal 2, reasoning by Claude
    # open http://localhost:3000/app/ and tap the microphone

Fully local reasoning instead (no web research):

    ollama serve && ollama pull qwen3.5:4b
    LLM_PROVIDER=ollama DEV_MODE=1 SEED_DEMO=0 SUPABASE_URL= SUPABASE_ANON_KEY= SUPABASE_SERVICE_ROLE_KEY= \
      VOICE_URL=ws://127.0.0.1:8791 npm start

Desktop companion prototype, "Hey Reachwise" without a browser (`m` + Enter mutes, Ctrl+C closes the microphone):

    cd voice && .venv/bin/python -m reachwise_voice.local            # add --barge-in with headphones

Settings: `--engine auto|whisper|parakeet`, `--model`, `--voice`, `--port`, `--origin`, and `vocabulary.txt`
(add your own company names; restart the service). A different port also needs `VOICE_URL` on the web server.

Tests: `.venv/bin/python -m unittest discover -s tests -t .`
Benchmarks: `.venv/bin/python bench/stt_bench.py whisper small.en cuda 1`, `PYTHONPATH=. .venv/bin/python bench/wake_bench.py`
