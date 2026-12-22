"""Voice service for the web app. Binds to this machine only.

The browser streams microphone audio (16 kHz PCM16, echo-cancelled by the browser) and keeps doing the reasoning calls
it already does; this service does VAD, recognition, synthesis and barge-in. Protocol: docs/voice/ARCHITECTURE.md."""
import argparse
import asyncio
import json
import os
from pathlib import Path

import numpy as np
from websockets.asyncio.server import serve

from .session import Session, Settings

ROOT = Path(__file__).resolve().parent.parent
MAX_MESSAGE = 64 * 1024


class BrowserBrain:
    """The reply arrives from the browser as it streams from the Reachwise API."""

    def __init__(self):
        self.queues = {}
        self.turn = lambda: 0

    async def reply(self, text, unsure=()):
        turn = self.turn()
        queue = self.queues.setdefault(turn, asyncio.Queue())
        try:
            while (delta := await asyncio.wait_for(queue.get(), timeout=150)) is not None:
                yield delta
        finally:
            self.queues.pop(turn, None)

    def push(self, turn, delta):
        if turn in self.queues or turn == self.turn():  # deltas of an interrupted turn are dropped
            self.queues.setdefault(turn, asyncio.Queue()).put_nowait(delta)


class Service:
    def __init__(self, stt, tts, vad_factory, origins):
        self.stt, self.tts, self.vad_factory, self.origins = stt, tts, vad_factory, origins

    async def handle(self, ws):
        brain = BrowserBrain()

        async def emit(event, audio=None):
            await ws.send(json.dumps(event))
            if audio is not None:
                await ws.send((np.clip(audio, -1, 1) * 32767).astype('<i2').tobytes())

        session = Session(self.stt, self.tts, brain, self.vad_factory(), emit, Settings())
        brain.turn = lambda: session.turn
        await emit({'type': 'ready', 'stt': self.stt.name, 'device': self.stt.device})
        saying = None
        try:
            async for message in ws:
                if isinstance(message, bytes):
                    await session.feed(np.frombuffer(message[:len(message) // 2 * 2], dtype='<i2').astype(np.float32) / 32768)
                    continue
                m = json.loads(message)
                kind = m.get('type')
                if kind == 'reply_delta':
                    brain.push(m.get('turn'), str(m.get('text', ''))[:4000])
                elif kind == 'reply_end':
                    brain.push(m.get('turn'), None)
                elif kind == 'interrupt':
                    if saying:
                        saying.cancel()
                    await session.interrupt('user')
                elif kind == 'played':
                    session.played()
                elif kind == 'say':
                    if saying:
                        saying.cancel()
                    saying = asyncio.ensure_future(session.say(str(m.get('text', ''))[:4000]))
                elif kind == 'settings':
                    session.s.wake_required = bool(m.get('wake'))
                    session.awake_until = 0
        finally:
            if saying:
                saying.cancel()
            await session.close()

    def serve(self, host, port):
        # any web page can try to reach localhost, so only the app's own origins are accepted
        return serve(self.handle, host, port, origins=self.origins, max_size=MAX_MESSAGE)


def engines(args):
    from .tts import Kokoro
    from .vad import Silero
    from .vocab import Vocabulary
    from . import stt as recognisers
    vocabulary = Vocabulary(args.vocabulary)
    engine = args.engine
    if engine == 'auto':  # Whisper needs a GPU to be fast enough; Parakeet is the CPU choice
        engine = 'whisper' if args.device != 'cpu' and os.path.exists('/dev/nvidia0') else 'parakeet'
    if engine == 'parakeet':
        stt = recognisers.Parakeet(vocabulary=vocabulary)
    else:
        stt = recognisers.Whisper(args.model, device=args.device, vocabulary=vocabulary)
    tts = Kokoro(voice=args.voice)
    stt.transcribe(np.zeros(16000, dtype=np.float32))  # load kernels before the first person speaks
    tts.synthesize('Ready.')
    return stt, tts, Silero


def options(parser):
    parser.add_argument('--engine', choices=['auto', 'whisper', 'parakeet'], default=os.environ.get('VOICE_ENGINE', 'auto'))
    parser.add_argument('--model', default=os.environ.get('VOICE_STT_MODEL', 'small.en'))
    parser.add_argument('--device', choices=['auto', 'cuda', 'cpu'], default='auto')
    parser.add_argument('--voice', default=os.environ.get('VOICE_TTS_VOICE', 'af_heart'))
    parser.add_argument('--vocabulary', default=str(ROOT / 'vocabulary.txt'))


async def main():
    p = argparse.ArgumentParser(description='Reachwise local voice service')
    options(p)
    p.add_argument('--port', type=int, default=8791)
    p.add_argument('--origin', action='append', help='allowed web origin (default: the local app)')
    args = p.parse_args()
    origins = args.origin or ['http://localhost:3000', 'http://127.0.0.1:3000']
    service = Service(*engines(args), origins)
    async with service.serve('127.0.0.1', args.port):
        print(f'voice service ready on ws://127.0.0.1:{args.port} for {", ".join(origins)}', flush=True)
        await asyncio.Future()


if __name__ == '__main__':
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
