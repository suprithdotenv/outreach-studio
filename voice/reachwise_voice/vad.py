"""Silero voice activity detection, frame by frame (512 samples at 16 kHz = 32 ms)."""
import numpy as np

FRAME = 512
RATE = 16000


class Silero:
    def __init__(self):
        import onnxruntime as ort
        # locate the model file without importing the package, which needs torch
        from importlib.util import find_spec
        from pathlib import Path
        opts = ort.SessionOptions()
        opts.inter_op_num_threads = opts.intra_op_num_threads = 1
        self.session = ort.InferenceSession(str(Path(find_spec('silero_vad').origin).parent / 'data' / 'silero_vad.onnx'), sess_options=opts, providers=['CPUExecutionProvider'])
        self.reset()

    def reset(self):
        self.state = np.zeros((2, 1, 128), dtype=np.float32)
        self.context = np.zeros((1, 64), dtype=np.float32)

    def __call__(self, frame: np.ndarray) -> float:
        x = np.concatenate([self.context, frame.reshape(1, -1).astype(np.float32)], axis=1)
        out, self.state = self.session.run(None, {'input': x, 'state': self.state, 'sr': np.array(RATE, dtype=np.int64)})
        self.context = x[:, -64:]
        return float(out[0][0])
