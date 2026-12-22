"""One voice conversation: microphone frames in, events and speech out. Knows nothing about transports or about how
replies are produced, so the web socket, the desktop companion and the tests all drive the same code.

Output goes through `emit(event: dict, audio: np.ndarray | None)`. Listening continues while speaking, and speech from
the person cancels the reply at once (barge-in)."""
import asyncio
import collections
import time

import numpy as np

from .text import Chunker
from .vad import FRAME, RATE
from .wake import wake

FRAME_MS = FRAME * 1000 / RATE


class Settings:
    def __init__(self, **kw):
        self.threshold = 0.5
        self.start_ms = 96          # speech needed to open an utterance
        self.barge_ms = 224         # longer while we are speaking, so a cough or echo does not cut the reply
        self.end_ms = 640           # silence that ends an utterance
        self.pre_roll_ms = 320
        self.max_s = 30
        self.partial_every_s = 0.8  # live partial transcripts; 0 disables
        self.wake_required = False
        self.follow_up_s = 12       # after a reply, no wake phrase is needed for this long
        self.__dict__.update(kw)


class Session:
    def __init__(self, stt, tts, brain, vad, emit, settings=None, clock=time.monotonic):
        self.stt, self.tts, self.brain, self.vad, self._emit = stt, tts, brain, vad, emit
        self.s = settings or Settings()
        self.clock = clock
        self.state = 'idle'
        self.awake_until = 0.0
        self._pre = collections.deque(maxlen=max(1, int(self.s.pre_roll_ms / FRAME_MS)))
        self._utterance, self._voiced, self._silent = [], 0, 0
        self._rest = np.zeros(0, dtype=np.float32)
        self._reply = None      # task producing the current reply
        self._pending = set()
        self._partial_at = 0.0
        self._partial_task = None
        self._stt_lock = asyncio.Lock()
        self._speaking_until = 0.0
        self.turn = 0           # numbers each utterance handed to the brain

    # ---------- output ----------
    async def emit(self, event, audio=None):
        await self._emit(event, audio)

    async def set_state(self, state):
        if state != self.state:
            self.state = state
            await self.emit({'type': 'state', 'state': state})

    @property
    def speaking(self):
        return self.clock() < self._speaking_until or self.state == 'speaking'

    def played(self):
        """The transport reports that everything sent has been played."""
        self._speaking_until = 0.0
        if self.state == 'speaking' and (not self._reply or self._reply.done()):
            self.state = 'idle'
            self.awake_until = self.clock() + self.s.follow_up_s
            return self._spawn(self.emit({'type': 'state', 'state': 'idle'}))

    def _spawn(self, coro):
        task = asyncio.ensure_future(coro)
        self._pending.add(task)
        task.add_done_callback(self._pending.discard)
        return task

    # ---------- input ----------
    async def feed(self, pcm: np.ndarray):
        """pcm: float32 mono at 16 kHz, any length."""
        data = np.concatenate([self._rest, pcm])
        n = len(data) // FRAME
        for i in range(n):
            await self._frame(data[i * FRAME:(i + 1) * FRAME])
        self._rest = data[n * FRAME:]

    async def _frame(self, frame):
        speech = self.vad(frame) >= self.s.threshold
        if not self._utterance:
            self._pre.append(frame)
            self._voiced = self._voiced + 1 if speech else 0
            busy = self.state in ('speaking', 'thinking') or self.speaking
            need = self.s.barge_ms if busy else self.s.start_ms
            if self._voiced * FRAME_MS >= need:
                self._utterance = list(self._pre) if not busy else list(self._pre)[-int(need / FRAME_MS) - 3:]
                self._silent = 0
                self._partial_at = self.clock() + self.s.partial_every_s
                if busy:
                    await self.interrupt('speech')
                if not self.s.wake_required or self.clock() < self.awake_until:
                    await self.set_state('listening')
            return
        self._utterance.append(frame)
        self._silent = 0 if speech else self._silent + 1
        seconds = len(self._utterance) * FRAME / RATE
        if self._silent * FRAME_MS >= self.s.end_ms or seconds >= self.s.max_s:
            audio = np.concatenate(self._utterance)
            self._utterance, self._voiced = [], 0
            self._pre.clear()
            self.vad.reset()
            self._reply = self._spawn(self._respond(audio, self.clock()))
        elif self.s.partial_every_s and self.state == 'listening' and self.clock() >= self._partial_at and (not self._partial_task or self._partial_task.done()):
            self._partial_at = self.clock() + self.s.partial_every_s
            self._partial_task = self._spawn(self._partial(np.concatenate(self._utterance)))

    async def _transcribe(self, audio):
        async with self._stt_lock:
            return await asyncio.to_thread(self.stt.transcribe, audio)

    async def _partial(self, audio):
        heard = await self._transcribe(audio)
        if heard.text and self._utterance:
            await self.emit({'type': 'partial', 'text': heard.text})

    # ---------- reply ----------
    async def interrupt(self, reason='user'):
        """Stop speaking and abandon the reply. Research running in the backend is not affected."""
        started = time.perf_counter()
        was = self.state
        task, self._reply = self._reply, None
        self._speaking_until = 0.0
        await self.emit({'type': 'stop_audio', 'reason': reason})
        if task and not task.done():
            task.cancel()
        if was in ('speaking', 'thinking'):
            await self.emit({'type': 'metric', 'name': 'interrupt_ms', 'value': round((time.perf_counter() - started) * 1000, 2)})
        await self.set_state('idle')

    async def _respond(self, audio, ended_at):
        try:
            heard = await self._transcribe(audio)
            stt_ms = (self.clock() - ended_at) * 1000
            text = heard.text
            # silence or noise that the recogniser turned into words
            if not text or (heard.no_speech > 0.6 and heard.confidence < 0.5):
                return await self.set_state('idle')
            if self.s.wake_required and self.clock() >= self.awake_until:
                matched, rest = wake(text)
                if not matched:
                    return await self.set_state('idle')
                await self.emit({'type': 'wake'})
                self.awake_until = self.clock() + self.s.follow_up_s
                if not rest:
                    await self.set_state('speaking')
                    await self._say('Yes?', ended_at)
                    return
                text = rest
            else:
                matched, rest = wake(text)
                if matched and rest:
                    text = rest
            self.turn += 1
            await self.emit({'type': 'transcript', 'role': 'user', 'turn': self.turn, 'text': text, 'confidence': round(heard.confidence, 3), 'unsure': heard.unsure})
            await self.emit({'type': 'metric', 'name': 'stt_ms', 'value': round(stt_ms)})
            await self.respond_to(text, ended_at, heard)
        except asyncio.CancelledError:
            raise
        except Exception as e:  # tell the person; never die silently
            await self.emit({'type': 'error', 'message': str(e)[:200]})
            await self.set_state('idle')

    async def respond_to(self, text, ended_at, heard=None):
        await self.set_state('thinking')
        chunker, queue = Chunker(), asyncio.Queue()
        speaker = asyncio.ensure_future(self._speak(queue, ended_at))
        said = ''
        try:
            unsure = heard.unsure if heard and heard.confidence < 0.6 else []
            async for delta in self.brain.reply(text, unsure=unsure):
                said += delta
                for piece in chunker.push(delta):
                    queue.put_nowait(piece)
            for piece in chunker.flush():
                queue.put_nowait(piece)
            queue.put_nowait(None)
            await speaker
            await self.emit({'type': 'transcript', 'role': 'assistant', 'text': said.strip()})
            if self.clock() >= self._speaking_until:  # playback already finished while the reply was closing
                await self.set_state('idle')
        finally:
            if not speaker.done():
                speaker.cancel()

    async def _speak(self, queue, ended_at):
        first = True
        while True:
            piece = await queue.get()
            if piece is None:
                break
            await self._say(piece, ended_at if first else None)
            first = False
        if first:
            await self.set_state('idle')

    async def _say(self, piece, ended_at=None):
        audio = await asyncio.to_thread(self.tts.synthesize, piece)
        if not len(audio):
            return
        await self.set_state('speaking')
        if ended_at is not None:
            await self.emit({'type': 'metric', 'name': 'first_audio_ms', 'value': round((self.clock() - ended_at) * 1000)})
        self._speaking_until = max(self._speaking_until, self.clock()) + len(audio) / self.tts.rate
        await self.emit({'type': 'audio', 'rate': self.tts.rate}, audio)

    async def say(self, text):
        """Speak something that did not come from the person's voice (a typed turn's reply, a notification)."""
        for piece in (c := Chunker(first_min=10 ** 6)).push(text) + c.flush():
            await self._say(piece)

    async def drain(self):
        while self._pending:
            await asyncio.gather(*list(self._pending), return_exceptions=True)

    async def close(self):
        for task in list(self._pending):
            task.cancel()
        await self.drain()
