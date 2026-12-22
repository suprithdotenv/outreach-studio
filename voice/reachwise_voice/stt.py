"""Local speech recognition with faster-whisper (CTranslate2). No audio leaves the machine."""
import ctypes
import glob
import os
import site
from dataclasses import dataclass, field

import numpy as np


def _load_cuda_libs():
    # pip-installed CUDA libraries are not on the loader path; preload them so CTranslate2 can find them
    for root in site.getsitepackages():
        for pattern in ('nvidia/cublas/lib/lib*.so.*', 'nvidia/cudnn/lib/lib*.so.*'):
            for lib in sorted(glob.glob(os.path.join(root, pattern))):
                try:
                    ctypes.CDLL(lib, mode=ctypes.RTLD_GLOBAL)
                except OSError:
                    pass


@dataclass
class Heard:
    text: str
    confidence: float  # 0..1, mean word probability
    unsure: list = field(default_factory=list)  # words the model was not sure of
    no_speech: float = 0.0


class Whisper:
    def __init__(self, model='small.en', device='auto', compute=None, vocabulary=None, beam=1):
        from faster_whisper import WhisperModel
        if device == 'auto':
            device = 'cuda' if os.path.exists('/dev/nvidia0') else 'cpu'
        if device == 'cuda':
            _load_cuda_libs()
        self.device, self.name, self.beam = device, model, beam
        self.vocabulary = vocabulary
        self.model = WhisperModel(model, device=device, compute_type=compute or ('int8_float16' if device == 'cuda' else 'int8'))

    def transcribe(self, audio: np.ndarray) -> Heard:
        v = self.vocabulary
        segments, _ = self.model.transcribe(
            audio, language='en', beam_size=self.beam, temperature=0.0, condition_on_previous_text=False,
            without_timestamps=False, word_timestamps=True,
            # prompt only: adding faster-whisper's `hotwords` on top measured worse (bench/README.md)
            initial_prompt=v.prompt() if v else None)
        segments = list(segments)
        words = [w for s in segments for w in (s.words or [])]
        text = ''.join(s.text for s in segments).strip()
        if v:
            text = v.normalise(text)
        return Heard(
            text=text,
            confidence=float(np.mean([w.probability for w in words])) if words else 0.0,
            unsure=[w.word.strip(' .,?!') for w in words if w.probability < 0.45][:6],
            no_speech=float(max((s.no_speech_prob for s in segments), default=1.0)))


class Parakeet:
    """NVIDIA Parakeet TDT (CC-BY-4.0 weights) through sherpa-onnx, on CPU. No word confidences or biasing: the
    vocabulary is applied only as exact-alias spelling fixes, and `confidence` is reported as 1.0."""

    def __init__(self, model='sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8', device='cpu', vocabulary=None):
        import sherpa_onnx
        from .tts import MODELS
        d = MODELS / model
        if not (d / 'tokens.txt').exists():
            import tarfile
            import urllib.request
            archive = MODELS / f'{model}.tar.bz2'
            urllib.request.urlretrieve(f'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/{model}.tar.bz2', archive)
            with tarfile.open(archive) as t:
                t.extractall(MODELS, filter='data')
            archive.unlink()
        self.name, self.device, self.vocabulary = model, 'cpu', vocabulary
        self.model = sherpa_onnx.OfflineRecognizer.from_transducer(
            encoder=str(d / 'encoder.int8.onnx'), decoder=str(d / 'decoder.int8.onnx'), joiner=str(d / 'joiner.int8.onnx'),
            tokens=str(d / 'tokens.txt'), model_type='nemo_transducer', num_threads=6)

    def transcribe(self, audio):
        stream = self.model.create_stream()
        stream.accept_waveform(16000, audio)
        self.model.decode_stream(stream)
        text = stream.result.text.strip()
        if self.vocabulary:
            text = self.vocabulary.normalise(text)
        return Heard(text=text, confidence=1.0 if text else 0.0, no_speech=0.0 if text else 1.0)
