// Collects microphone samples into 32 ms frames of 16-bit PCM for the local voice service.
class Frames extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Int16Array(512); this.n = 0; this.sum = 0; }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel) return true;
    for (const v of channel) {
      this.buf[this.n++] = Math.max(-1, Math.min(1, v)) * 32767; this.sum += v * v;
      if (this.n === this.buf.length) {
        const pcm = this.buf.buffer.slice(0);
        this.port.postMessage({ pcm, level: Math.min(1, Math.sqrt(this.sum / this.n) * 4) }, [pcm]);
        this.n = 0; this.sum = 0;
      }
    }
    return true;
  }
}
registerProcessor('frames', Frames);
