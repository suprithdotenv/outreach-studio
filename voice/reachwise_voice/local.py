"""Desktop companion prototype: this computer's microphone and speaker, wake phrase "Hey Reachwise", no browser.

Audio never leaves the machine. The reasoning goes to the Reachwise server (--url). Ctrl+C stops listening;
`m` + Enter mutes and unmutes the microphone."""
import argparse
import asyncio
import os
import sys
import threading

import numpy as np
import sounddevice as sd

from .brain import Reachwise
from .server import engines, options
from .session import Session, Settings


class Speaker:
    """Plays queued audio and can drop it instantly."""

    def __init__(self, rate, device=None):
        self.buf, self.lock = np.zeros(0, np.float32), threading.Lock()
        self.stream = sd.OutputStream(samplerate=rate, channels=1, dtype='float32', blocksize=int(rate * 0.02), device=device, callback=self._fill)
        self.stream.start()

    def _fill(self, out, frames, *_):
        with self.lock:
            chunk, self.buf = self.buf[:frames], self.buf[frames:]
        out[:, 0] = 0
        out[:len(chunk), 0] = chunk

    def play(self, audio):
        with self.lock:
            self.buf = np.concatenate([self.buf, audio])

    def stop(self):
        with self.lock:
            self.buf = np.zeros(0, np.float32)

    @property
    def busy(self):
        return len(self.buf) > 0


async def main():
    p = argparse.ArgumentParser(description=__doc__)
    options(p)
    p.add_argument('--url', default=os.environ.get('REACHWISE_URL', 'http://127.0.0.1:3000'))
    p.add_argument('--no-wake', action='store_true', help='answer everything, without the wake phrase')
    p.add_argument('--barge-in', action='store_true', help='keep listening while speaking. Use headphones or an echo-cancelled device')
    p.add_argument('--input', help='microphone name or number (see python -m sounddevice)')
    p.add_argument('--output')
    p.add_argument('--show-text', action='store_true', help='print what was heard and said')
    args = p.parse_args()
    device = lambda v: int(v) if v and v.isdigit() else v
    stt, tts, vad = engines(args)
    speaker = Speaker(tts.rate, device(args.output))
    loop, frames = asyncio.get_running_loop(), asyncio.Queue(maxsize=200)
    muted = False

    async def emit(event, audio=None):
        kind = event['type']
        if kind == 'audio':
            speaker.play(audio)
        elif kind == 'stop_audio':
            speaker.stop()
        elif kind == 'state':
            print(f'[{"muted" if muted else event["state"]}]', flush=True)
        elif kind == 'error':
            print('error:', event['message'], flush=True)
        elif kind == 'transcript' and args.show_text:
            print(f'{event["role"]}: {event["text"]}', flush=True)

    async def on_event(name, data):
        if name == 'task':
            print('research started; open the web app to follow it and approve any drafts', flush=True)

    brain = Reachwise(args.url, token=os.environ.get('REACHWISE_TOKEN', 'local'), on_event=on_event)
    session = Session(stt, tts, brain, vad(), emit, Settings(wake_required=not args.no_wake, partial_every_s=0))

    def capture(data, *_):
        if not muted:
            loop.call_soon_threadsafe(lambda x=data[:, 0].copy(): frames.full() or frames.put_nowait(x))

    def forget():
        while not frames.empty():
            frames.get_nowait()
        session.reset_input()

    def keys():
        nonlocal muted
        for line in sys.stdin:
            if line.strip() == 'm':
                muted = not muted
                loop.call_soon_threadsafe(forget)  # speech from before the mute must not join what comes after
                print('[microphone muted]' if muted else '[listening]', flush=True)

    threading.Thread(target=keys, daemon=True).start()
    with sd.InputStream(samplerate=16000, channels=1, dtype='float32', blocksize=512, device=device(args.input), callback=capture):
        print('Listening. ' + ('Say "Hey Reachwise".' if session.s.wake_required else 'Just speak.'), flush=True)
        was_busy = False
        while True:
            frame = await frames.get()
            if was_busy and not speaker.busy:
                session.played()
            was_busy = speaker.busy
            if speaker.busy and not args.barge_in:
                continue  # without echo cancellation the microphone would hear our own voice
            await session.feed(frame)


if __name__ == '__main__':
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print('\nmicrophone closed')
