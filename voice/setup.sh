#!/bin/sh
# Creates voice/.venv and downloads the models. Needs uv. Nothing is installed system-wide.
set -e
cd "$(dirname "$0")"
uv venv --python 3.12 .venv
# --no-deps: silero-vad and piper-tts would otherwise pull in PyTorch, which the engine does not use
grep -vE '^(silero-vad|piper-tts)==' requirements.txt > .requirements.main
uv pip install --python .venv/bin/python -r .requirements.main pathvalidate
grep -E '^(silero-vad|piper-tts)==' requirements.txt | xargs uv pip install --python .venv/bin/python --no-deps
rm .requirements.main
.venv/bin/python -c "
from reachwise_voice.server import engines, options
import argparse
p = argparse.ArgumentParser(); options(p); engines(p.parse_args([]))
print('models ready')
"
