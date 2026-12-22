// Voice through the local voice service (voice/): the microphone streams to this computer only, and speech is made there.
// The reply itself still comes from the normal turn API; its text is forwarded here to be spoken as it streams.
export function createLocalVoice({ url, onChange, onLevel, onPartial, onTranscript, onBargeIn, onWake, onError }) {
  let ws = null, mic = null, inCtx = null, outCtx = null, analyser = null, frame = 0;
  let next = 0, state = 'idle', wake = false, audioRate = 24000;
  let attempt = 0, accepting = false; // stop() during a slow start() must win
  let pending = null, bound = null, typed = ''; // turn numbers from the service; text of a typed turn waiting to be spoken
  const playing = new Set();
  const send = (m) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); };

  function meter() {
    const samples = new Uint8Array(analyser.fftSize);
    const tick = () => {
      if (playing.size) {
        analyser.getByteTimeDomainData(samples);
        let sum = 0; for (const v of samples) sum += ((v - 128) / 128) ** 2;
        onLevel(Math.min(1, Math.sqrt(sum / samples.length) * 4));
      }
      frame = requestAnimationFrame(tick);
    };
    tick();
  }
  function play(pcm) {
    const ints = new Int16Array(pcm);
    if (!ints.length || !outCtx) return;
    const buffer = outCtx.createBuffer(1, ints.length, audioRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < ints.length; i++) data[i] = ints[i] / 32768;
    const source = outCtx.createBufferSource();
    source.buffer = buffer; source.connect(analyser);
    next = Math.max(next, outCtx.currentTime);
    source.start(next); next += buffer.duration;
    playing.add(source);
    source.onended = () => { playing.delete(source); if (!playing.size) { onLevel(0); send({ type: 'played' }); onChange(); } };
    onChange();
  }
  function silence() {
    for (const s of playing) { s.onended = null; try { s.stop(); } catch (e) { /* already ended */ } }
    playing.clear(); next = 0; onLevel(0);
  }

  function receive(e) {
    if (typeof e.data !== 'string') { play(e.data); return; }
    const m = JSON.parse(e.data);
    if (m.type === 'state') { state = m.state; onChange(); }
    else if (m.type === 'audio') audioRate = m.rate;
    else if (m.type === 'stop_audio') { silence(); if (m.reason === 'speech') { bound = pending = null; accepting = true; onBargeIn(); accepting = false; } onChange(); }
    else if (m.type === 'partial') onPartial(m.text);
    else if (m.type === 'wake') onWake();
    else if (m.type === 'error') onError(m.message);
    else if (m.type === 'transcript' && m.role === 'user') {
      const turn = m.turn;
      // handing the words over stops the previous reply; that must not stop the reply to these words
      accepting = true;
      const done = onTranscript(m.text);
      accepting = false;
      pending = turn;
      // if nothing was said back (a "stop" command, an error), release the service
      Promise.resolve(done).finally(() => { if (pending === turn) pending = null; send({ type: 'reply_end', turn }); });
    }
  }

  async function start() {
    if (ws) return;
    ws = {}; // claimed: a second tap while connecting does nothing
    const mine = ++attempt;
    // everything opened so far belongs to this attempt until it is the current one
    let stream = null, input = null, socket = null;
    const abandoned = () => {
      if (mine === attempt) return false;
      if (stream) stream.getTracks().forEach((t) => t.stop());
      if (input) input.close().catch(() => {});
      if (socket) socket.close();
      return true;
    };
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (abandoned()) return;
      mic = stream;
      input = inCtx = new AudioContext({ sampleRate: 16000 });
      outCtx = new AudioContext();
      analyser = outCtx.createAnalyser(); analyser.fftSize = 512; analyser.connect(outCtx.destination);
      await inCtx.audioWorklet.addModule('/app/assistant/mic-worklet.js');
      if (abandoned()) return;
      socket = new WebSocket(url);
      socket.binaryType = 'arraybuffer';
      await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('Could not connect to the local voice service. Check that it is running and allows this address, then tap again.')); });
      if (abandoned()) return;
      ws = socket;
      socket.onmessage = receive;
      socket.onclose = () => { if (ws === socket) { stop(); onError('The local voice service disconnected.'); } };
      send({ type: 'settings', wake });
      const node = new AudioWorkletNode(inCtx, 'frames');
      node.port.onmessage = (e) => {
        if (ws !== socket || socket.readyState !== 1) return;
        socket.send(e.data.pcm);
        if (!playing.size) onLevel(e.data.level);
      };
      inCtx.createMediaStreamSource(mic).connect(node);
      for (const t of mic.getAudioTracks()) t.onended = () => { if (ws === socket) { stop(); onError('The microphone was disconnected.'); } };
      meter();
      onChange();
    } catch (e) {
      if (abandoned()) return;
      stop();
      onError(e.name === 'NotAllowedError' ? 'Microphone is blocked. Allow it in your browser\'s site settings, or type instead.' : e.message);
    }
  }
  function stop() {
    attempt++;
    const socket = ws; ws = null;
    if (socket && socket.close) socket.close();
    silence(); cancelAnimationFrame(frame);
    if (mic) mic.getTracks().forEach((t) => t.stop());
    for (const c of [inCtx, outCtx]) if (c) c.close().catch(() => {});
    mic = inCtx = outCtx = null; pending = bound = null; typed = ''; state = 'idle';
    onChange();
  }

  return {
    start, stop,
    get active() { return !!(ws && ws.readyState === 1); },
    get state() { return state; },
    get wake() { return wake; },
    setWake(on) { wake = on; send({ type: 'settings', wake }); },
    // the same shape as the browser speaker, so the turn code does not care which is in use
    get speaking() { return playing.size > 0; },
    unlock() {},
    feed(delta) {
      if (pending !== null) { bound = pending; pending = null; }
      if (bound !== null) send({ type: 'reply_delta', turn: bound, text: delta });
      else typed += delta;
    },
    flush() {
      if (bound !== null) { send({ type: 'reply_end', turn: bound }); bound = null; }
      else if (typed) { send({ type: 'say', text: typed }); typed = ''; }
    },
    say(text) { send({ type: 'say', text }); },
    cancel() {
      typed = ''; bound = null; silence();
      if (accepting) return;
      // always tell the service: it may be between two chunks of speech with nothing playing here
      pending = null; send({ type: 'interrupt' }); onChange();
    },
  };
}
