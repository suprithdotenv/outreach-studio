import { api } from '../api.js';
import { html, setHTML, ic, on, $, $$, countUp, empty, errorState, toast } from '../ui.js';
import { lineChart, barChart, funnel } from '../charts.js';

let range = 30;
const label = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' });

export async function mount(root) {
  let a, destroyed = false;
  const load = async () => { a = await api.get('/analytics?range=' + range); };
  try { await load(); } catch (e) { setHTML(root, errorState(e.message)); on(root, 'click', '[data-act="retry"]', () => mount(root)); return {}; }

  const draw = () => {
    const none = !a.sent && !a.replies && !a.unsubscribes && !a.funnel.enrolled;
    const f = a.funnel;
    setHTML(root, html`<div class="page-head"><div><h1>Analytics</h1><p>Computed from your send and reply history. No opens or clicks are tracked, by design: it protects recipients' privacy and your deliverability.</p></div>
        <div class="actions"><div class="tabs" role="group" aria-label="Date range">${[7, 30, 90].map((r) => html`<button type="button" class="tab" data-range="${r}" aria-pressed="${String(r === range)}" aria-selected="${String(r === range)}">${r} days</button>`)}</div></div></div>
      <div class="kpi-grid">${[['send', 'Emails sent', a.sent, 0, ''], ['reply', 'Replies', a.replies, 0, ''], ['trending', 'Reply rate', a.reply_rate, 1, '%'], ['ban', 'Unsubscribes', a.unsubscribes, 0, '']].map(([ico, l, v, d, suf], i) => html`<div class="card kpi reveal-in" data-css="--d:${i * 60}ms"><div class="kpi-top"><span class="kpi-ico">${ic(ico, 'icon-sm')}</span>${l}</div><div class="kpi-val" data-count="${v}" data-dec="${d}" data-suf="${suf}">0</div><div class="kpi-sub">Last ${range} days</div></div>`)}</div>
      ${none ? html`<div class="card mt-4">${empty({ icon: 'chart', title: 'Nothing to chart yet', text: 'Once you enrol leads and send your first messages, trends and your funnel show up here.', actions: [{ label: 'Create a campaign', href: '#/campaigns', primary: true }] })}</div>` : html`
      <div class="dash-grid"><section class="card" aria-labelledby="a1"><div class="card-head"><h2 id="a1">Sent and replies</h2><div class="legend right"><span><i class="lg-a"></i>Sent</span><span><i class="lg-b"></i>Replies</span></div></div><div class="card-pad" id="c-line"></div></section>
        <section class="card" aria-labelledby="a2"><div class="card-head"><h2 id="a2">Funnel</h2><span class="muted right">All time</span></div><div class="card-pad">${funnel([{ label: 'Enrolled', value: f.enrolled }, { label: 'Emailed', value: f.sent }, { label: 'Replied', value: f.replied }, { label: 'Meeting', value: f.meeting }, { label: 'Won', value: f.won }])}</div></section></div>
      <div class="dash-grid even"><section class="card" aria-labelledby="a3"><div class="card-head"><h2 id="a3">Replies per day</h2></div><div class="card-pad" id="c-rep"></div></section>
        <section class="card" aria-labelledby="a4"><div class="card-head"><h2 id="a4">Unsubscribes per day</h2></div><div class="card-pad" id="c-uns"></div></section></div>`}`);
    $$('[data-count]', root).forEach((n) => countUp(n, n.dataset.count, { decimals: +n.dataset.dec, suffix: n.dataset.suf }));
    if (none) return;
    const labels = a.series.map((d) => label(d.date));
    lineChart($('#c-line', root), { labels, series: [{ label: 'Sent', color: '#5B5BF0', values: a.series.map((d) => d.sent) }, { label: 'Replies', color: '#22C55E', values: a.series.map((d) => d.replies) }] });
    barChart($('#c-rep', root), { labels, values: a.series.map((d) => d.replies), label: 'replies', color: '#22C55E' });
    barChart($('#c-uns', root), { labels, values: a.series.map((d) => d.unsubscribes), label: 'unsubscribes', color: '#F59E0B' });
  };
  draw();
  on(root, 'click', '[data-range]', async (e, b) => {
    range = +b.dataset.range;
    try { await load(); if (!destroyed) { draw(); $(`[data-range="${range}"]`, root).focus(); } } catch (x) { toast(x.message, 'err'); }
  });
  return { destroy() { destroyed = true; } };
}
