"""Word error rate, term accuracy and latency per recogniser. Usage: stt_bench.py ENGINE MODEL DEVICE VOCAB(0|1)"""
import json
import re
import subprocess
import sys
import time

import jiwer
import numpy as np
import soundfile as sf

from audio import PHRASES, ROOT, build

NUMBERS = {'5': 'five'}


def norm(t):
    t = t.lower().replace('ar/vr', 'arvr').replace('programme', 'program').replace('organising', 'organizing')
    return ' '.join(NUMBERS.get(w, w) for w in re.sub(r"[^a-z0-9 ]+", ' ', t).split())


def vram():
    try:
        out = subprocess.run(['nvidia-smi', '--query-compute-apps=pid,used_memory', '--format=csv,noheader,nounits'], capture_output=True, text=True).stdout
        import os
        return sum(int(m) for p, m in (l.split(', ') for l in out.split('\n') if l) if int(p) == os.getpid())
    except (OSError, ValueError):
        return None


def rss():
    return int(re.search(r'VmRSS:\s+(\d+)', open('/proc/self/status').read())[1]) // 1024


def main(engine, model, device, use_vocab):
    from reachwise_voice.vocab import Vocabulary
    vocabulary = Vocabulary(ROOT / 'vocabulary.txt') if use_vocab == '1' else None
    if engine == 'whisper':
        from reachwise_voice.stt import Whisper
        stt = Whisper(model, device=device, vocabulary=vocabulary)
    else:
        from reachwise_voice.stt import Parakeet
        stt = Parakeet(model, device=device, vocabulary=vocabulary)
    samples = build()
    stt.transcribe(sf.read(samples[0][2], dtype='float32')[0])  # warm up
    rows = []
    for condition, i, path in samples:
        audio = sf.read(path, dtype='float32')[0]
        t = time.perf_counter()
        heard = stt.transcribe(audio)
        ms = (time.perf_counter() - t) * 1000
        ref, terms = PHRASES[i]
        terms = terms.split(';')
        found = [f' {norm(k)} ' in f' {norm(heard.text)} ' for k in terms]
        rows.append({'condition': condition, 'ref': ref, 'hyp': heard.text, 'ms': ms, 'audio_s': len(audio) / 16000,
                     'terms': len(terms), 'found': sum(found), 'missed': [k for k, ok in zip(terms, found) if not ok], 'conf': heard.confidence})

    def score(sel):
        return {'wer': round(100 * jiwer.wer([norm(r['ref']) for r in sel], [norm(r['hyp']) for r in sel]), 1),
                'terms': round(100 * sum(r['found'] for r in sel) / sum(r['terms'] for r in sel), 1)}

    result = {'engine': engine, 'model': model, 'device': device, 'vocab': use_vocab == '1', 'overall': score(rows),
              'by_condition': {c: score([r for r in rows if r['condition'] == c]) for c in dict.fromkeys(r['condition'] for r in rows)},
              'latency_ms': {'p50': round(float(np.percentile([r['ms'] for r in rows], 50))), 'p95': round(float(np.percentile([r['ms'] for r in rows], 95)))},
              'vram_mib': vram(), 'rss_mib': rss(), 'rows': rows}
    out = ROOT / 'bench' / 'results'
    out.mkdir(exist_ok=True)
    (out / f'{engine}-{model}-{device}-{"vocab" if result["vocab"] else "plain"}.json').write_text(json.dumps(result, indent=1))
    print(json.dumps({k: v for k, v in result.items() if k not in ('rows', 'by_condition')}))


if __name__ == '__main__':
    main(*sys.argv[1:5])
