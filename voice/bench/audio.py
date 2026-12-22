"""Builds the spoken test set. All speech is synthetic (no human recordings are shipped):
Kokoro American/British voices, Hindi-trained Kokoro voices reading English (a rough accent proxy, NOT a substitute
for Indian English speakers) and espeak. Conditions add speed changes and noise."""
import subprocess
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
OUT = ROOT / 'models' / 'bench-audio'
PHRASES = [line.split('\t') for line in (ROOT / 'bench' / 'phrases.tsv').read_text().splitlines() if line]
CONDITIONS = {  # name: (voice, speed, noise, snr_db)
    'us': ('af_heart', 1.0, None, None), 'uk': ('bm_george', 1.0, None, None),
    'us-fast': ('am_michael', 1.35, None, None), 'hi-accent': ('hm_omega', 1.0, None, None),
    'hi-accent-f': ('hf_alpha', 0.95, None, None), 'white-10db': ('af_heart', 1.0, 'white', 10),
    'babble-10db': ('bf_emma', 1.0, 'babble', 10), 'espeak': ('espeak', 1.0, None, None),
}


def resample(x, src, dst=16000):
    n = int(len(x) * dst / src)
    return np.interp(np.arange(n) * src / dst, np.arange(len(x)), x).astype(np.float32)


def mix(speech, noise, snr):
    noise = np.resize(noise, len(speech))
    gain = np.sqrt(np.mean(speech ** 2) / (np.mean(noise ** 2) * 10 ** (snr / 10) + 1e-12))
    return np.clip(speech + noise * gain, -1, 1).astype(np.float32)


def build():
    from reachwise_voice.tts import Kokoro
    from reachwise_voice.text import speakable
    OUT.mkdir(parents=True, exist_ok=True)
    tts, rng = Kokoro(), np.random.default_rng(7)
    babble = None
    for name, (voice, speed, noise, snr) in CONDITIONS.items():
        for i, (text, _) in enumerate(PHRASES):
            path = OUT / f'{name}-{i:02d}.wav'
            if path.exists():
                continue
            if voice == 'espeak':
                subprocess.run(['espeak-ng', '-v', 'en-us', '-s', '165', '-w', str(path), speakable(text)], check=True)
                x, rate = sf.read(path, dtype='float32')
            else:
                tts.speed = speed
                x, rate = tts.synthesize(text, voice=voice), tts.rate
            x = resample(x, rate)
            x = np.concatenate([np.zeros(3200, np.float32), x, np.zeros(3200, np.float32)])
            if noise == 'white':
                x = mix(x, rng.standard_normal(len(x)).astype(np.float32), snr)
            elif noise == 'babble':
                if babble is None:
                    tts.speed = 1.0
                    babble = sum(np.resize(resample(tts.synthesize(t, voice=v), tts.rate), 16000 * 6) for v, t in [
                        ('am_adam', 'The quarterly report is due next week and the meeting moved to the small room.'),
                        ('af_bella', 'I think we should order lunch before the queue gets long again today.'),
                        ('bm_lewis', 'Has anyone seen the charger I left on the desk yesterday afternoon?')])
                x = mix(x, babble, snr)
            sf.write(path, x, 16000)
    return [(name, i, OUT / f'{name}-{i:02d}.wav') for name in CONDITIONS for i in range(len(PHRASES))]


if __name__ == '__main__':
    print(len(build()), 'samples in', OUT)
