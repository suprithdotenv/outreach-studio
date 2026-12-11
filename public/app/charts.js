// Hand-written SVG charts. Everything interpolated into markup is a number or an esc()-ed label (via html``).
import { html, raw, setHTML } from './ui.js';

const nice = (max) => { if (max <= 4) return 4; const p = Math.pow(10, Math.floor(Math.log10(max))); const m = max / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; };
const f1 = (n) => Math.round(n * 10) / 10;

// series: [{label, color, values[]}], labels: x labels (same length). Hover shows a tooltip with all series values.
export function lineChart(host, { labels, series, height = 240 }) {
  const W = 720, H = height, L = 36, R = 12, T = 12, B = 26;
  const n = labels.length;
  const max = nice(Math.max(1, ...series.flatMap((s) => s.values)));
  const x = (i) => L + (n <= 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (n - 1));
  const y = (v) => T + (H - T - B) * (1 - v / max);
  const ticks = [0, 1, 2, 3, 4].map((i) => (max * i) / 4);
  const step = Math.max(1, Math.ceil(n / 7));
  const path = (s) => s.values.map((v, i) => `${i ? 'L' : 'M'}${f1(x(i))} ${f1(y(v))}`).join(' ');
  const total = series.reduce((a, s) => a + s.values.reduce((b, v) => b + v, 0), 0);
  setHTML(host, html`<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${series.map((s) => s.label).join(', ')} over time">
    <defs>${series.map((s, k) => html`<linearGradient id="lg${k}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${s.color}" stop-opacity=".28"/><stop offset="1" stop-color="${s.color}" stop-opacity="0"/></linearGradient>`)}</defs>
    <g class="grid">${ticks.map((t) => html`<line x1="${L}" x2="${W - R}" y1="${f1(y(t))}" y2="${f1(y(t))}"/><text x="${L - 8}" y="${f1(y(t)) + 4}" text-anchor="end">${Math.round(t)}</text>`)}</g>
    ${labels.map((l, i) => (i % step === 0 || i === n - 1 ? html`<text x="${f1(x(i))}" y="${H - 6}" text-anchor="middle">${l}</text>` : ''))}
    ${series.map((s, k) => html`${n > 1 ? html`<path class="area" d="${path(s)} L${f1(x(n - 1))} ${f1(y(0))} L${f1(x(0))} ${f1(y(0))}Z" fill="url(#lg${k})"/>` : ''}<path class="line" pathLength="1" d="${path(s)}" stroke="${s.color}"/>`)}
    <line class="cross" y1="${T}" y2="${H - B}" x1="0" x2="0"/>
    ${series.map((s) => html`<circle class="pt" r="5" fill="${s.color}" cx="0" cy="0"/>`)}
    <rect class="hit" x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}" fill="transparent"/>
  </svg><div class="chart-tip" role="presentation"></div>
  ${total === 0 ? html`<div class="muted mt-2">No activity in this period yet.</div>` : ''}</div>`);
  const chart = host.querySelector('.chart'), svg = chart.querySelector('svg'), tip = chart.querySelector('.chart-tip');
  const cross = svg.querySelector('.cross'), pts = [...svg.querySelectorAll('.pt')];
  const move = (e) => {
    const r = svg.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const i = Math.max(0, Math.min(n - 1, Math.round(n <= 1 ? 0 : ((px - L) / (W - L - R)) * (n - 1))));
    cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i));
    pts.forEach((p, k) => { p.setAttribute('cx', x(i)); p.setAttribute('cy', y(series[k].values[i])); });
    tip.replaceChildren();
    const b = document.createElement('b'); b.textContent = labels[i]; tip.appendChild(b);
    series.forEach((s) => { const d = document.createElement('div'); d.textContent = `${s.label}: ${s.values[i]}`; tip.appendChild(d); });
    tip.style.left = `${Math.max(60, Math.min(r.width - 60, (x(i) / W) * r.width))}px`;
    chart.classList.add('hover');
  };
  const hit = svg.querySelector('.hit');
  hit.addEventListener('pointermove', move); hit.addEventListener('pointerdown', move);
  hit.addEventListener('pointerleave', () => chart.classList.remove('hover'));
}

export function barChart(host, { labels, values, color = '#5B5BF0', label = 'Count', height = 200 }) {
  const W = 720, H = height, L = 36, R = 8, T = 10, B = 26;
  const n = labels.length;
  const max = nice(Math.max(1, ...values));
  const bw = (W - L - R) / n;
  const y = (v) => T + (H - T - B) * (1 - v / max);
  const step = Math.max(1, Math.ceil(n / 7));
  setHTML(host, html`<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${label} per day">
    <g class="grid">${[0, 1, 2, 3, 4].map((i) => html`<line x1="${L}" x2="${W - R}" y1="${f1(y((max * i) / 4))}" y2="${f1(y((max * i) / 4))}"/><text x="${L - 8}" y="${f1(y((max * i) / 4)) + 4}" text-anchor="end">${Math.round((max * i) / 4)}</text>`)}</g>
    ${values.map((v, i) => html`<rect class="bar" data-css="--i:${i}" x="${f1(L + i * bw + bw * 0.18)}" y="${f1(y(v))}" width="${f1(bw * 0.64)}" height="${f1(Math.max(0, H - B - y(v)))}" rx="3" fill="${color}"><title>${labels[i]}: ${v} ${label}</title></rect>${i % step === 0 || i === n - 1 ? html`<text x="${f1(L + i * bw + bw / 2)}" y="${H - 6}" text-anchor="middle">${labels[i]}</text>` : ''}`)}
  </svg></div>`);
}

export function sparkline(values) {
  const W = 100, H = 40, n = values.length, max = Math.max(1, ...values);
  if (n < 2 || !values.some((v) => v > 0)) return raw('');
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${f1((i / (n - 1)) * W)} ${f1(H - 4 - (v / max) * (H - 8))}`).join(' ');
  return html`<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><path pathLength="1" d="${d}" vector-effect="non-scaling-stroke"/></svg>`;
}

export function funnel(stages) {
  const top = Math.max(1, stages[0].value);
  return html`<div class="funnel">${stages.map((s, i) => {
    const pct = Math.round((s.value / top) * 100);
    const conv = i && stages[i - 1].value ? Math.round((s.value / stages[i - 1].value) * 100) + '% of prev' : '';
    return html`<div class="funnel-row"><span>${s.label}</span><div class="funnel-bar" role="img" aria-label="${s.label}: ${s.value}"><i data-css="--w:${pct}%;--i:${i}"></i></div><span class="num"><b>${s.value}</b> <small class="faint">${conv}</small></span></div>`;
  })}</div>`;
}

export function ring(pct, size = 56) {
  const r = 24, c = 2 * Math.PI * r;
  return html`<svg class="ring" width="${size}" height="${size}" viewBox="0 0 56 56" role="img" aria-label="${pct}% complete"><defs><linearGradient id="ringgrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#5B5BF0"/><stop offset="1" stop-color="#C026D3"/></linearGradient></defs>
    <circle class="bg" cx="28" cy="28" r="${r}"/><circle class="fg" cx="28" cy="28" r="${r}" transform="rotate(-90 28 28)" stroke-dasharray="${f1(c)}" stroke-dashoffset="${f1(c * (1 - pct / 100))}"/><text x="28" y="33" text-anchor="middle">${pct}%</text></svg>`;
}
