"""Wake phrase matching on a local transcript. openWakeWord's ready-made models are non-commercial and there is no
"Hey Reachwise" model, so short speech segments are transcribed locally and matched here. Nothing is uploaded."""
import re
from difflib import SequenceMatcher

# "high" is how "hi" is often transcribed. "a" is deliberately absent: it made "a rich wife" wake the assistant.
_GREETING = {'hey', 'hay', 'hi', 'high', 'okay', 'ok', 'hello'}
_TARGETS = ('reachwise', 'richwise', 'reachwize')


def wake(text):
    """Returns (matched, rest_of_utterance)."""
    words = re.findall(r"[A-Za-z0-9'/]+", text)
    low = [w.lower().replace("'", '') for w in words]
    for i in range(min(len(low), 3)):
        if low[i] not in _GREETING:
            continue
        for span in (1, 2):
            joined = ''.join(low[i + 1:i + 1 + span])
            if joined and max(SequenceMatcher(None, joined, t).ratio() for t in _TARGETS) >= 0.82:
                rest = text
                for w in words[:i + 1 + span]:
                    rest = rest[rest.find(w) + len(w):]
                return True, rest.lstrip(' ,.!?-')
    return False, ''
