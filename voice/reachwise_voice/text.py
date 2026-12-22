"""Turning a streamed reply into speakable chunks."""
import re

_END = re.compile(r'(?<=[.!?])["\')\]]?\s+|\n+')
_CLAUSE = re.compile(r'(?<=[,;:])\s+')


class Chunker:
    """Emits a chunk at each sentence end; the first chunk may break at a comma so speech starts sooner."""

    def __init__(self, first_min=24, max_len=220):
        self.buf, self.first, self.first_min, self.max_len = '', True, first_min, max_len

    def push(self, delta):
        self.buf += delta
        out = []
        while True:
            cut = None
            for m in _END.finditer(self.buf):
                if m.start() >= 2 and not re.search(r'\b(e\.g|i\.e|etc|Mr|Ms|Dr|Rs)\.$', self.buf[:m.start()]):
                    cut = m.end()
                    break
            if cut is None and self.first:
                m = next((m for m in _CLAUSE.finditer(self.buf) if m.start() >= self.first_min), None)
                cut = m.end() if m else None
            if cut is None and len(self.buf) > self.max_len:
                space = self.buf.rfind(' ', 0, self.max_len)
                cut = space + 1 if space > 0 else self.max_len
            if cut is None:
                return out
            piece, self.buf = self.buf[:cut].strip(), self.buf[cut:]
            if piece:
                out.append(piece)
                self.first = False

    def flush(self):
        piece, self.buf = self.buf.strip(), ''
        self.first = True
        return [piece] if piece else []


_SAY = [(r'https?://\S+', 'the link on screen'), (r'[*_#`>]+', ''), (r'\bAR/VR\b', 'A R, V R'), (r'\bPostgreSQL\b', 'Postgres Q L'),
        (r'\bFastAPI\b', 'Fast A P I'), (r'\bSaaS\b', 'sass'), (r'\bB2B\b', 'B to B'), (r'\bICP\b', 'I C P'), (r'\bCRM\b', 'C R M'), (r'\bRs\.?\s?', 'rupees ')]


def speakable(text):
    for pattern, repl in _SAY:
        text = re.sub(pattern, repl, text)
    return ' '.join(text.split())
