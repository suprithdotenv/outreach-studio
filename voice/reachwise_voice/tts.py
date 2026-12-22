"""Local speech synthesis with Kokoro (Apache-2.0 weights), chunk by chunk so it can be cancelled between chunks."""
import os
import urllib.request
from pathlib import Path

import numpy as np

from .text import speakable

MODELS = Path(os.environ.get('REACHWISE_MODELS', Path(__file__).resolve().parent.parent / 'models'))
_BASE = 'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/'
FILES = {'kokoro-v1.0.int8.onnx': _BASE + 'kokoro-v1.0.int8.onnx', 'voices-v1.0.bin': _BASE + 'voices-v1.0.bin'}


def download():
    MODELS.mkdir(parents=True, exist_ok=True)
    for name, url in FILES.items():
        if not (MODELS / name).exists():
            print('downloading', name)
            urllib.request.urlretrieve(url, MODELS / (name + '.part'))
            (MODELS / (name + '.part')).rename(MODELS / name)


class Kokoro:
    rate = 24000

    def __init__(self, voice='af_heart', speed=1.05, model=None):
        from kokoro_onnx import Kokoro as Engine
        download()
        self.engine = Engine(str(MODELS / (model or os.environ.get('REACHWISE_TTS_MODEL', 'kokoro-v1.0.int8.onnx'))), str(MODELS / 'voices-v1.0.bin'))
        self.voice, self.speed = voice, speed

    def synthesize(self, text, voice=None) -> np.ndarray:
        text = speakable(text)
        if not any(c.isalnum() for c in text):
            return np.zeros(0, dtype=np.float32)
        audio, rate = self.engine.create(text, voice=voice or self.voice, speed=self.speed, lang='en-us')
        assert rate == self.rate
        return np.asarray(audio, dtype=np.float32)
