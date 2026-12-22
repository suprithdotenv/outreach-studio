"""Wake phrase "Hey Reachwise" through the real recogniser, and barge-in timing through the real VAD.
Speech is synthetic; see audio.py."""
import asyncio
import json

import numpy as np
import soundfile as sf

from audio import CONDITIONS, ROOT, build, mix, resample

from reachwise_voice.session import Session, Settings
from reachwise_voice.stt import Whisper
from reachwise_voice.tts import Kokoro
from reachwise_voice.vad import Silero
from reachwise_voice.vocab import Vocabulary
from reachwise_voice.wake import wake

POSITIVE = ['Hey Reachwise.', 'Hey Reachwise, find me sponsors.', 'Okay Reachwise, what did you find?', 'Hi Reachwise, stop the research.']
NEGATIVE = ['Hey, reach out to the wise man.', 'Hey Richard, are you there?', 'We should research this wisely.', 'Hey, which way is the lift?',
            'They reach wide audiences.', 'Hey Raj, the price is right.', 'A rich wife and a big house.', 'Okay, each one of us is wise.']
VOICES = ['af_heart', 'am_michael', 'bm_george', 'bf_emma', 'hm_omega', 'hf_alpha']


def clip(tts, text, voice, noisy, rng):
    x = resample(tts.synthesize(text, voice=voice), tts.rate)
    x = np.concatenate([np.zeros(3200, np.float32), x, np.zeros(3200, np.float32)])
    return mix(x, rng.standard_normal(len(x)).astype(np.float32), 10) if noisy else x


async def barge_in(tts, rng):
    """Milliseconds of audio from the first sample of the person's speech to the order to stop playback."""
    results, missed = [], 0
    for voice in VOICES:
        for noisy in (False, True):
            fed, stopped = [0], []

            async def emit(event, audio=None):
                if event['type'] == 'stop_audio':
                    stopped.append(fed[0])

            session = Session(None, tts, None, Silero(), emit, Settings(partial_every_s=0))
            session.state = 'speaking'
            session._respond = lambda *a: asyncio.sleep(0)
            speech = resample(tts.synthesize('Wait, stop there please.', voice=voice), tts.rate)
            onset = int(np.argmax(np.abs(speech) > 0.02))
            lead = 16000
            audio = np.concatenate([np.zeros(lead, np.float32), speech])
            if noisy:  # steady background noise 20 dB below the speech
                audio = mix(audio, rng.standard_normal(len(audio)).astype(np.float32), 20)
            for i in range(0, len(audio), 512):
                fed[0] = i + 512
                await session.feed(audio[i:i + 512])
                if stopped:
                    break
            if stopped and stopped[0] >= lead + onset:
                results.append((stopped[0] - lead - onset) / 16)
            else:
                missed += 1
            await session.close()
    return results, missed


def main():
    rng = np.random.default_rng(3)
    tts, stt = Kokoro(), Whisper('small.en', vocabulary=Vocabulary(ROOT / 'vocabulary.txt'))
    out = {}
    for name, phrases in (('positive', POSITIVE), ('negative', NEGATIVE)):
        hits, total, wrong = 0, 0, []
        for text in phrases:
            for voice in VOICES:
                for noisy in (False, True):
                    heard = stt.transcribe(clip(tts, text, voice, noisy, rng)).text
                    got = wake(heard)[0]
                    total += 1
                    hits += got
                    if got != (name == 'positive'):
                        wrong.append(f'{voice}{"+noise" if noisy else ""}: {heard}')
        out[name] = {'activated': hits, 'of': total, 'wrong': wrong}
    others = [stt.transcribe(sf.read(p, dtype='float32')[0]).text for _, _, p in build()]
    out['other_speech'] = {'activated': sum(wake(t)[0] for t in others), 'of': len(others)}
    ms, missed = asyncio.run(barge_in(tts, rng))
    out['barge_in_ms'] = {'n': len(ms), 'missed': missed, 'p50': round(float(np.median(ms))), 'max': round(max(ms))}
    (ROOT / 'bench' / 'results' / 'wake-bargein.json').write_text(json.dumps(out, indent=1))
    print(json.dumps(out, indent=1))


if __name__ == '__main__':
    main()
