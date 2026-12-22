// Browser speech in and out. Isolated here so another speech provider can replace it.
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
export const canListen = !!Recognition;
export const canSpeak = 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
export const isMobile = (navigator.userAgentData && navigator.userAgentData.mobile)
  || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || window.matchMedia('(pointer: coarse)').matches;

// One recognition session. Callbacks: onStart, onText(interim), onEnd({text, error}).
export function listen({ onStart, onText, onEnd, onLevel }) {
  const rec = new Recognition();
  rec.lang = navigator.language || 'en-IN';
  rec.interimResults = true;
  rec.continuous = false;
  let finalText = '', interim = '', error = null, ended = false, cancelled = false;
  let meter = null;

  rec.onstart = () => { onStart(); if (!isMobile) meter = startMeter(onLevel); };
  rec.onresult = (e) => {
    interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) finalText += r[0].transcript; else interim += r[0].transcript;
    }
    onText((finalText + interim).trim());
  };
  rec.onerror = (e) => { error = e.error; };
  const finish = () => {
    if (ended) return;
    ended = true;
    if (meter) meter.stop();
    onEnd({ text: cancelled ? '' : (finalText + interim).trim(), error: cancelled ? 'aborted' : error });
  };
  rec.onend = finish;
  try { rec.start(); } catch (e) { error = 'start-failed'; setTimeout(finish, 0); }
  return {
    stop: () => { try { rec.stop(); } catch (e) { finish(); } },
    cancel: () => { cancelled = true; try { rec.abort(); } catch (e) { /* not started */ } finish(); },
  };
}

// Desktop only: a second microphone stream would break recognition on many phones.
function startMeter(onLevel) {
  let stopped = false, stream = null, ctx = null, frame = 0;
  const stop = () => {
    stopped = true; cancelAnimationFrame(frame);
    if (stream) stream.getTracks().forEach((t) => t.stop());
    if (ctx) ctx.close().catch(() => {});
    onLevel(0);
  };
  if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.AudioContext) {
    navigator.mediaDevices.getUserMedia({ audio: true }).then((s) => {
      stream = s;
      if (stopped) { s.getTracks().forEach((t) => t.stop()); return; }
      ctx = new AudioContext();
      const analyser = ctx.createAnalyser(); analyser.fftSize = 512;
      ctx.createMediaStreamSource(s).connect(analyser);
      const samples = new Uint8Array(analyser.fftSize);
      const tick = () => {
        analyser.getByteTimeDomainData(samples);
        let sum = 0; for (const v of samples) sum += ((v - 128) / 128) ** 2;
        onLevel(Math.min(1, Math.sqrt(sum / samples.length) * 4));
        frame = requestAnimationFrame(tick);
      };
      tick();
    }).catch(() => { /* the orb just stays calm */ });
  }
  return { stop };
}

export function speakable(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\bhttps?:\/\/\S+|\bwww\.\S+/gi, ' ')
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_`~#|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Speaks a reply sentence by sentence while it streams in.
export function createSpeaker({ onChange, onPulse }) {
  let buffer = '', pending = 0, generation = 0, unlocked = false, active = false;
  const live = new Set(); // keeps utterances referenced; some browsers drop their events otherwise
  const set = (v) => { if (v !== active) { active = v; onChange(v); } };

  function say(sentence) {
    const text = speakable(sentence);
    if (!canSpeak || !/[\p{L}\p{N}]/u.test(text)) return;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = navigator.language || 'en-IN';
    const mine = generation;
    let done = false;
    const finish = () => {
      if (done) return; done = true;
      clearTimeout(watchdog); live.delete(u);
      if (mine !== generation) return;
      pending = Math.max(0, pending - 1);
      if (!pending) set(false);
    };
    // Some systems have no voices and never fire "end"; do not stay stuck in "speaking".
    let watchdog = setTimeout(() => { if (!speechSynthesis.speaking) finish(); }, 5000);
    u.onstart = () => { clearTimeout(watchdog); watchdog = setTimeout(finish, 4000 + text.length * 120); };
    u.onboundary = () => onPulse();
    u.onend = finish;
    u.onerror = finish;
    pending++; live.add(u);
    set(true);
    speechSynthesis.speak(u);
  }
  // Cut finished sentences (and very long clauses) off the buffer.
  function drain(all) {
    let m;
    while ((m = /^([\s\S]*?(?:[.!?…](?=\s)|\n))\s*/.exec(buffer)) || (buffer.length > 220 && (m = /^([\s\S]{60,220}?[,;:])\s/.exec(buffer)))) {
      say(m[1]); buffer = buffer.slice(m[0].length);
    }
    if (all && buffer.trim()) { say(buffer); buffer = ''; }
  }
  return {
    get speaking() { return active; },
    // Mobile browsers only allow speech that follows a tap.
    unlock() {
      if (!canSpeak || unlocked) return;
      unlocked = true;
      const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u);
    },
    feed(delta) { buffer += delta; drain(false); },
    flush() { drain(true); },
    say,
    cancel() { generation++; buffer = ''; pending = 0; live.clear(); if (canSpeak) speechSynthesis.cancel(); set(false); },
  };
}
