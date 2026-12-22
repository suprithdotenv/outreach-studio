"""Fast tests of the engine logic with stand-in recogniser, voice and VAD. Real models are measured in bench/."""
import asyncio
import unittest

import numpy as np

from reachwise_voice.server import BrowserBrain
from reachwise_voice.session import Session, Settings
from reachwise_voice.stt import Heard
from reachwise_voice.text import Chunker, speakable
from reachwise_voice.vad import FRAME
from reachwise_voice.vocab import Vocabulary
from reachwise_voice.wake import wake

LOUD, QUIET = np.ones(FRAME, np.float32) * 0.5, np.zeros(FRAME, np.float32)


class Vad:
    def __call__(self, f):
        return 1.0 if f.mean() > 0.1 else 0.0

    def reset(self):
        pass


class Stt:
    def __init__(self, *texts):
        self.texts = list(texts)

    def transcribe(self, audio):
        return Heard(self.texts.pop(0) if self.texts else '', 0.9)


class Tts:
    rate = 24000

    def synthesize(self, text, voice=None):
        return np.zeros(24000, np.float32)


class Brain:
    def __init__(self, *chunks, hang=False):
        self.chunks, self.hang, self.asked, self.cancelled = chunks, hang, [], False

    async def reply(self, text, unsure=()):
        self.asked.append(text)
        try:
            for c in self.chunks:
                yield c
            if self.hang:
                await asyncio.sleep(3600)
        finally:
            self.cancelled = self.hang


def make(stt, brain, **settings):
    events = []

    async def emit(event, audio=None):
        events.append(event)

    return Session(stt, Tts(), brain, Vad(), emit, Settings(partial_every_s=0, **settings)), events


async def speak(session, loud=20, quiet=25):
    for _ in range(loud):
        await session.feed(LOUD)
    for _ in range(quiet):
        await session.feed(QUIET)


async def settle():
    for _ in range(20):
        await asyncio.sleep(0.01)


def of(events, kind):
    return [e for e in events if e['type'] == kind]


class Turns(unittest.IsolatedAsyncioTestCase):
    async def test_utterance_is_transcribed_answered_and_spoken_sentence_by_sentence(self):
        s, events = make(Stt('find sponsors'), Brain('Sure. ', 'I will look now.'))
        await speak(s)
        await s.drain()
        self.assertEqual([e['text'] for e in of(events, 'transcript')], ['find sponsors', 'Sure. I will look now.'])
        self.assertEqual(len(of(events, 'audio')), 2)
        # the reply's text is never published before its audio has started
        kinds = [(e['type'], e.get('role')) for e in events]
        self.assertLess(kinds.index(('audio', None)), kinds.index(('transcript', 'assistant')))

    async def test_noise_shorter_than_the_start_window_does_nothing(self):
        s, events = make(Stt('x'), Brain('hi'))
        await speak(s, loud=2)
        await s.drain()
        self.assertEqual(events, [])

    async def test_speaking_over_the_reply_stops_audio_and_cancels_the_brain(self):
        brain = Brain('Here is a long answer. ', hang=True)
        s, events = make(Stt('tell me', 'wait, stop'), brain)
        await speak(s)
        await settle()
        self.assertEqual(s.state, 'speaking')
        for _ in range(8):
            await s.feed(LOUD)
        await settle()
        self.assertEqual(of(events, 'stop_audio')[0]['reason'], 'speech')
        self.assertTrue(brain.cancelled)
        await s.close()

    async def test_a_cough_while_speaking_does_not_interrupt(self):
        s, events = make(Stt('tell me'), Brain('Answer. ', hang=True))
        await speak(s)
        await settle()
        await speak(s, loud=4, quiet=3)
        self.assertEqual(of(events, 'stop_audio'), [])
        await s.close()

    async def test_wake_phrase_gates_replies_then_allows_a_follow_up(self):
        brain = Brain('Yes. ')
        s, events = make(Stt('we should get lunch', 'Hey Reachwise, find sponsors', 'only cloud credits'), brain, wake_required=True)
        for _ in range(3):
            await speak(s)
            await s.drain()
            s.played()
            await s.drain()
        self.assertEqual(brain.asked, ['find sponsors', 'only cloud credits'])
        self.assertEqual(len(of(events, 'wake')), 1)
        # speech that was not for the assistant is never published
        self.assertNotIn('lunch', str(events))

    async def test_recogniser_failure_is_reported(self):
        class Broken:
            def transcribe(self, audio):
                raise RuntimeError('gpu lost')

        s, events = make(Broken(), Brain())
        await speak(s)
        await s.drain()
        self.assertEqual(of(events, 'error')[0]['message'], 'gpu lost')
        self.assertEqual(s.state, 'idle')

    async def test_browser_brain_drops_deltas_of_an_old_turn(self):
        b = BrowserBrain()
        b.turn = lambda: 2
        got = []

        async def read():
            async for d in b.reply('x'):
                got.append(d)

        task = asyncio.ensure_future(read())
        await asyncio.sleep(0)
        b.push(1, 'stale')
        b.push(2, 'fresh')
        b.push(2, None)
        await task
        self.assertEqual(got, ['fresh'])


class Words(unittest.TestCase):
    def test_vocabulary_fixes_only_listed_phrases(self):
        v = Vocabulary(extra=['PostgreSQL = postgres sequel', 'AR/VR = a r v r', 'B2B = b to b', 'LinkedIn = linked in'])
        self.assertEqual(v.normalise('use Postgres sequel for a r v r'), 'use PostgreSQL for AR/VR')
        for untouched in ('the sequel to postgres', 'I linked into it', 'from a to b', 'club to bar'):
            self.assertEqual(v.normalise(untouched), untouched)

    def test_wake_phrase(self):
        for text, rest in [('Hey Reachwise, find sponsors.', 'find sponsors.'), ('hey reach wise what is up', 'what is up'),
                           ('Hey, Richwise.', ''), ('Okay reachwise stop', 'stop'), ('High Reachwise, stop.', 'stop.')]:
            self.assertEqual(wake(text), (True, rest), text)
        for text in ('reach the wise man', 'hey there everyone', 'I told him to hey Reachwise yesterday', 'hey research this', 'A rich wife and a big house.'):
            self.assertFalse(wake(text)[0], text)

    def test_chunking_starts_early_and_keeps_abbreviations(self):
        c = Chunker()
        self.assertEqual(c.push('I found several good options, '), ['I found several good options,'])
        self.assertEqual(c.push('e.g. two in Pune. Next'), ['e.g. two in Pune.'])
        self.assertEqual(c.flush(), ['Next'])
        self.assertEqual(Chunker().push('Version 2.5 is out'), [])

    def test_speakable(self):
        self.assertEqual(speakable('**Ask** at https://x.dev about B2B'), 'Ask at the link on screen about B to B')



class SlowStt(Stt):
    def transcribe(self, audio):
        import time
        time.sleep(0.15)
        self.lengths = getattr(self, 'lengths', []) + [len(audio)]
        return Heard('the whole sentence' if len(audio) > 30000 else 'half', 0.9)


class Regressions(unittest.IsolatedAsyncioTestCase):
    async def test_speaking_again_during_transcription_joins_one_utterance_and_one_reply(self):
        brain, stt = Brain('Once. '), SlowStt()
        s, events = make(stt, brain)
        await speak(s)
        await settle_briefly()
        await speak(s)
        await s.drain()
        self.assertEqual(brain.asked, ['the whole sentence'])
        self.assertEqual(len(of(events, 'audio')), 1)
        self.assertGreater(stt.lengths[-1], stt.lengths[0])

    async def test_interrupt_stops_typed_speech_and_nothing_follows(self):
        s, events = make(Stt(), Brain())
        s.start_say('One sentence. Two sentence. Three sentence. Four sentence.')
        await asyncio.sleep(0.01)
        for _ in range(10):
            await s.feed(LOUD)
        await s.drain()
        kinds = [e['type'] for e in events]
        self.assertNotIn('audio', kinds[kinds.index('stop_audio'):])
        await s.close()

    async def test_played_while_tools_run_is_thinking_and_keeps_the_follow_up_window(self):
        s, _ = make(Stt('go'), Brain('Looking. ', hang=True), wake_required=False)
        await speak(s)
        await settle()
        s.played()
        self.assertEqual(s.state, 'thinking')
        self.assertGreater(s.awake_until, s.clock())
        await s.close()

    async def test_a_stop_while_the_person_is_talking_keeps_listening(self):
        s, _ = make(Stt(), Brain())
        for _ in range(10):
            await s.feed(LOUD)
        await s.interrupt('user')
        self.assertEqual(s.state, 'listening')

    async def test_background_talk_over_a_reply_is_not_run_without_the_wake_phrase(self):
        now = [0.0]
        brain = Brain('Answer. ', hang=True)
        s, _ = make(Stt('Hey Reachwise, find sponsors', 'did you feed the dog'), brain, wake_required=True)
        s.clock = lambda: now[0]
        await speak(s)
        await settle()
        now[0] = 100.0
        s.state = 'speaking'
        await speak(s)
        await settle()
        self.assertEqual(brain.asked, ['find sponsors'])
        await s.close()

    async def test_repeated_pauses_cannot_grow_one_utterance_without_limit(self):
        stt = SlowStt()
        s, _ = make(stt, Brain(), max_s=4)
        for _ in range(8):
            await speak(s)
            await settle_briefly()
        await s.drain()
        self.assertLess(max(stt.lengths), 16000 * 8)
        self.assertGreater(len(stt.lengths), 1)

    async def test_speech_between_two_spoken_chunks_stops_the_rest(self):
        class SlowTts(Tts):
            def synthesize(self, text, voice=None):
                import time
                time.sleep(0.1)
                return super().synthesize(text)

        s, events = make(Stt(), Brain())
        s.tts = SlowTts()
        s.start_say('One sentence. Two sentence. Three sentence.')
        await asyncio.sleep(0.15)  # first chunk sent, second still being made
        s.played()
        for _ in range(10):
            await s.feed(LOUD)
        self.assertEqual(of(events, 'stop_audio')[0]['reason'], 'speech')
        await s.close()

    async def test_reset_input_drops_half_heard_audio(self):
        s, _ = make(Stt(), Brain())
        for _ in range(10):
            await s.feed(LOUD)
        s.reset_input()
        self.assertEqual(s._utterance, [])


async def settle_briefly():
    await asyncio.sleep(0.03)


if __name__ == '__main__':
    unittest.main()
