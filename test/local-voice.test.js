// The browser client of the local voice service, with the browser APIs stood in for, and the local model provider.
const test = require('node:test');
const assert = require('node:assert');

const sent = []; let socket; let releaseMic; const tracks = [];
const node = () => ({ connect() {}, port: {} });
class Ctx {
  constructor() { this.audioWorklet = { addModule: async () => {} }; this.destination = {}; }
  createAnalyser() { return { ...node(), fftSize: 0, getByteTimeDomainData() {} }; }
  createMediaStreamSource() { return node(); }
  close() { return Promise.resolve(); }
}
Object.assign(global, {
  AudioContext: Ctx,
  AudioWorkletNode: class { constructor() { this.port = {}; } },
  WebSocket: class { constructor() { socket = this; this.readyState = 1; setTimeout(() => this.onopen(), 0); } send(m) { if (typeof m === 'string') sent.push(JSON.parse(m)); } close() {} },
  requestAnimationFrame: () => 0, cancelAnimationFrame() {},
});
Object.defineProperty(global, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: () => new Promise((r) => { releaseMic = () => { const t = { stopped: false, stop() { this.stopped = true; } }; tracks.push(t); r({ getTracks: () => [t], getAudioTracks: () => [t] }); }; }) } } });

async function client(onTranscript = () => {}) {
  const { createLocalVoice } = await import('../public/app/assistant/local-voice.js');
  const noop = () => {};
  return createLocalVoice({ url: 'ws://x', onChange: noop, onLevel: noop, onPartial: noop, onTranscript, onBargeIn: noop, onWake: noop, onError: noop });
}

test('stop while the microphone is still being opened leaves nothing listening', async () => {
  const voice = await client();
  const starting = voice.start();
  voice.stop();
  releaseMic();
  await starting;
  assert.equal(voice.active, false);
  assert.equal(tracks.at(-1).stopped, true);
});

test('a voice turn with no reply does not swallow the next typed reply', async () => {
  let voice;
  voice = await client(() => { voice.cancel(); }); // "stop": handled without asking the model
  const starting = voice.start(); releaseMic(); await starting;
  sent.length = 0;
  socket.onmessage({ data: JSON.stringify({ type: 'transcript', role: 'user', turn: 1, text: 'stop' }) });
  assert.ok(!sent.some((m) => m.type === 'interrupt'), 'handing over the words must not cancel their own reply');
  await new Promise((r) => setImmediate(r));
  sent.length = 0;
  voice.feed('Typed answer.'); voice.flush();
  assert.deepEqual(sent, [{ type: 'say', text: 'Typed answer.' }]);
  sent.length = 0;
  voice.cancel();
  assert.deepEqual(sent, [{ type: 'interrupt' }], 'stop reaches the service even between chunks');
  voice.stop();
});

test('an interrupted local turn runs no further tools', async () => {
  const model = require('../src/brain/model');
  const real = global.fetch; const before = process.env.LLM_PROVIDER;
  process.env.LLM_PROVIDER = 'ollama';
  const line = JSON.stringify({ message: { tool_calls: [1, 2, 3].map(() => ({ function: { name: 't', arguments: {} } })) } });
  global.fetch = async () => ({ ok: true, body: [Buffer.from(`${line}\n`)] });
  const abort = new AbortController(); let ran = 0;
  try {
    await assert.rejects(model.converse({ system: 's', history: [{ role: 'user', content: 'x' }], state: '', tools: [], runTool: async () => { ran++; abort.abort(); return {}; }, onText() {}, signal: abort.signal }), { name: 'AbortError' });
    assert.equal(ran, 1);
  } finally { global.fetch = real; if (before === undefined) delete process.env.LLM_PROVIDER; else process.env.LLM_PROVIDER = before; }
});

test('local-only mode sends no draft or review text to a cloud provider', () => {
  const llm = require('../src/services/llm'); const config = require('../src/config');
  const before = process.env.LLM_PROVIDER; const key = process.env.GROQ_API_KEY;
  process.env.LLM_PROVIDER = 'ollama'; process.env.GROQ_API_KEY = 'fake';
  try { assert.ok(config.groqKey); assert.equal(llm.isAvailable(), false); }
  finally { if (before === undefined) delete process.env.LLM_PROVIDER; else process.env.LLM_PROVIDER = before; if (key === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = key; }
});
