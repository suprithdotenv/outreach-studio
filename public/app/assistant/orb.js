// The orb: layered gradients on a canvas. The core shows the voice state only; research is the separate CSS ring.
const COLORS = { idle: '#8FB8FF', requesting: '#8FB8FF', listening: '#55F0C0', thinking: '#B39CFF', speaking: '#73CFFF', error: '#FF7B81', offline: '#FF7B81' };
const rgba = (hex, a) => `rgba(${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)},${a})`;

export function createOrb(canvas) {
  const ctx = canvas.getContext('2d');
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  let state = 'idle', level = 0, shown = 0, pulse = 0, frame = 0, size = 0;

  function resize() {
    const css = canvas.clientWidth;
    if (!css) return;
    size = Math.round(css * Math.min(2, window.devicePixelRatio || 1));
    canvas.width = size; canvas.height = size;
    draw(performance.now());
  }

  function blob(x, y, r, color, alpha) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, rgba(color, alpha)); g.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }

  function draw(now) {
    if (!size) return;
    const still = calm.matches;
    const t = still ? 0 : now / 1000;
    shown += (level - shown) * 0.3; pulse *= 0.9;
    let scale = 1;
    if (!still) {
      if (state === 'idle') scale = 1 + Math.sin((t / 6) * Math.PI * 2) * 0.035;
      else if (state === 'listening') scale = 1 + shown * 0.18 + pulse * 0.08 + Math.sin(t * 2) * 0.01;
      else if (state === 'speaking') scale = 1 + shown * 0.18 + pulse * 0.13;
      else if (state === 'requesting') scale = 0.96 + Math.sin(t * 5) * 0.02;
    }
    const color = COLORS[state] || COLORS.idle;
    const c = size / 2, r = size * 0.34 * scale;
    ctx.clearRect(0, 0, size, size);
    ctx.globalCompositeOperation = 'source-over';
    blob(c, c, size / 2, color, 0.22 + shown * 0.2 + pulse * 0.12); // halo
    ctx.save();
    ctx.beginPath(); ctx.arc(c, c, r, 0, Math.PI * 2); ctx.clip();
    ctx.fillStyle = '#05070c'; ctx.fillRect(0, 0, size, size);
    ctx.globalCompositeOperation = 'lighter';
    const spin = state === 'thinking' ? t * 2.2 : t * 0.25;
    for (let i = 0; i < 3; i++) {
      const a = spin + (i * Math.PI * 2) / 3;
      const d = r * (state === 'thinking' ? 0.55 : 0.4);
      blob(c + Math.cos(a) * d, c + Math.sin(a) * d, r * (0.95 - i * 0.12), color, 0.38 - i * 0.07);
    }
    blob(c - r * 0.3, c - r * 0.38, r * 0.7, '#FFFFFF', 0.2);
    ctx.restore();
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = rgba(color, 0.65); ctx.lineWidth = Math.max(1, size * 0.006);
    ctx.beginPath(); ctx.arc(c, c, r, 0, Math.PI * 2); ctx.stroke();
  }

  function loop(now) { draw(now); frame = requestAnimationFrame(loop); }
  function run() {
    cancelAnimationFrame(frame);
    if (calm.matches || document.hidden) draw(performance.now());
    else frame = requestAnimationFrame(loop);
  }
  new ResizeObserver(resize).observe(canvas);
  document.addEventListener('visibilitychange', run);
  calm.addEventListener('change', run);
  run();
  return {
    set(next) { if (next !== state) { state = next; if (calm.matches || document.hidden) draw(performance.now()); } },
    level(v) { level = v; },
    pulse() { pulse = 1; },
  };
}
