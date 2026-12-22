"""Custom vocabulary: biases recognition, and normalises the spelling of exact, listed mis-hearings.
It never guesses: a phrase is rewritten only when it matches a listed alias word for word."""
import re
from pathlib import Path


class Vocabulary:
    def __init__(self, path=None, extra=()):
        self.terms, self.aliases = [], []
        lines = Path(path).read_text().splitlines() if path and Path(path).exists() else []
        for line in [*lines, *extra]:
            line = line.strip()
            if not line or line.startswith('#'):
                continue
            term, _, heard = (p.strip() for p in line.partition('='))
            self.terms.append(term)
            for alias in (a.strip() for a in heard.split(',')):
                if alias:
                    self.aliases.append((re.compile(r'(?<![\w/])' + r'[\s\-]+'.join(map(re.escape, alias.split())) + r'(?![\w/])', re.I), term))
        self.aliases.sort(key=lambda a: -len(a[0].pattern))

    def prompt(self):
        return 'Vocabulary: ' + ', '.join(self.terms) + '.' if self.terms else None

    def normalise(self, text):
        for pattern, term in self.aliases:
            text = pattern.sub(term, text)
        return text
