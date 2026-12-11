import { api } from '../api.js';
import { html, setHTML, ic, on, $, $$, countUp, badge, ago, empty, errorState, run, toast } from '../ui.js';
import { lineChart, barChart, funnel, sparkline, ring } from '../charts.js';
import { store, onboarding, refresh, loadCampaignCount } from '../store.js';

let range = 30;
const label = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' });

// Recent activity is assembled from real endpoints: replies, sent messages, newest leads.
async function activity() {
  const [replies, sent, leads] = await Promise.all([
    api.get('/replies').catch(() => []),
    api.get('/messages?status=sent').catch(() => []),
    api.get('/leads?sort=-created_at&page=1&page_size=6').catch(() => []),
  ]);
  return [
    ...replies.slice(0, 8).map((r) => ({ at: r.created_at, ico: 'reply', cls: 'ok', text: html`<b>${r.lead ? r.lead.name : 'A lead'}</b> replied`, sub: r.content || '', href: r.lead ? '#/leads/' + r.lead.id : '#/inbox' })),
    ...sent.slice(0, 8).map((m) => ({ at: m.sent_at || m.updated_at, ico: 'send', cls: '', text: html`${m.channel === 'linkedin' ? 'LinkedIn message' : 'Email'} sent to <b>${m.lead ? m.lead.name : 'a lead'}</b>`, sub: m.subject || '', href: m.lead ? '#/leads/' + m.lead.id : '#/queue' })),
    ...leads.map((l) => ({ at: l.created_at, ico: 'user', cls: 'warn', text: html`New lead <b>${l.name}</b>`, sub: [l.job_title, l.company].filter(Boolean).join(' at '), href: '#/leads/' + l.id })),
  ].filter((x) => x.at).sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 8);
}

export async function mount(view) {
  let destroyed = false;
  const load = async () => {
    const [c, a, act] = await Promise.all([api.get('/dashboard'), api.get('/analytics?range=' + range), activity(), loadCampaignCount()]);
    store.counts = c;
    return { c, a, act };
  };
  let data;
  try { data = await load(); } catch (e) { setHTML(view, errorState(e.message)); on(view, 'click', '[data-act="retry"]', () => mount(view)); return {}; }

  const render = () => {
    const { c, a, act } = data;
    const ob = onboarding();
    const showOb = ob.done < ob.steps.length && !(store.settings && store.settings.onboarding_done);
    const kpis = [
      { ico: 'users', label: 'Leads', v: c.leads, sub: `${c.qualified} qualified` },
      { ico: 'shield', label: 'Awaiting review', v: c.pending_review, sub: c.pending_review ? 'Open the review queue' : 'All caught up', href: '#/queue' },
      { ico: 'send', label: 'Emails sent', v: c.emails_sent, sub: `${a.sent} in the last ${range} days`, spark: a.series.map((d) => d.sent) },
      { ico: 'reply', label: 'Replies', v: c.replies, sub: `${a.reply_rate}% reply rate (${range}d)`, spark: a.series.map((d) => d.replies) },
      { ico: 'layers', label: 'Active sequences', v: c.active_enrollments, sub: 'Leads currently enrolled' },
    ];
    setHTML(view, html`
      <div class="page-head"><div><h1>Dashboard</h1><p>Your outreach at a glance. Every number is a real count from your account.</p></div>
        <div class="actions"><div class="tabs" role="group" aria-label="Date range">${[7, 30, 90].map((r) => html`<button type="button" class="tab" data-range="${r}" aria-pressed="${String(r === range)}" aria-selected="${String(r === range)}">${r}d</button>`)}</div><a class="btn btn-primary" href="#/campaigns">${ic('plus', 'icon-sm')} New campaign</a></div></div>
      ${showOb ? html`<section class="card card-pad mb-4" aria-labelledby="ob-h"><div class="row gap-4 mb-3">${ring(ob.pct)}<div class="grow"><h2 id="ob-h">Get set up</h2><p class="muted">${ob.done} of ${ob.steps.length} done. Finish these to send your first approved sequence.</p></div><button type="button" class="btn btn-ghost btn-sm" data-act="dismiss-ob">Dismiss</button></div>
        <ul class="checklist">${ob.steps.map((s, i) => html`<li class="${s.done ? 'done' : ''}"><span class="tick">${ic('check', 'icon-sm')}</span><div class="grow"><b>${i + 1}. ${s.title}</b><div class="muted">${s.text}</div></div>${s.done ? badge('done', 'ok') : html`<a class="btn btn-sm ${ob.steps.findIndex((x) => !x.done) === i ? 'btn-primary' : ''}" href="${s.href}">${s.cta}</a>`}</li>`)}</ul></section>` : ''}
      <div class="kpi-grid">${kpis.map((k, i) => html`<div class="card kpi card-hover reveal-in" data-css="--d:${i * 60}ms">
        <div class="kpi-top"><span class="kpi-ico">${ic(k.ico, 'icon-sm')}</span>${k.label}</div><div class="kpi-val" data-count="${k.v || 0}">0</div>
        <div class="kpi-sub">${k.href ? html`<a href="${k.href}">${k.sub}</a>` : k.sub}</div>${k.spark ? sparkline(k.spark) : ''}</div>`)}</div>
      <div class="dash-grid"><section class="card" aria-labelledby="ch1"><div class="card-head"><h2 id="ch1">Activity over time</h2><div class="legend right"><span><i class="lg-a"></i>Sent</span><span><i class="lg-b"></i>Replies</span></div></div><div class="card-pad" id="chart-line"></div></section>
        <section class="card" aria-labelledby="fn1"><div class="card-head"><h2 id="fn1">Funnel</h2><span class="muted right">All time</span></div><div class="card-pad" id="funnel"></div></section></div>
      <div class="dash-grid even"><section class="card" aria-labelledby="ra1"><div class="card-head"><h2 id="ra1">Recent activity</h2></div>
        ${act.length ? html`<ul class="activity">${act.map((x) => html`<li><span class="ai ${x.cls}">${ic(x.ico, 'icon-sm')}</span><div class="grow"><a href="${x.href}">${x.text}</a>${x.sub ? html`<div class="muted truncate">${x.sub}</div>` : ''}</div><span class="faint">${ago(x.at)}</span></li>`)}</ul>`
          : empty({ icon: 'clock', title: 'No activity yet', text: 'Add leads, draft messages and send. Everything that happens shows up here.', actions: [{ label: 'Add leads', href: '#/leads', primary: true }] })}</section>
        <section class="card" aria-labelledby="ub1"><div class="card-head"><h2 id="ub1">Emails sent per day</h2></div><div class="card-pad" id="chart-bar"></div></section></div>`);
    $$('[data-count]', view).forEach((n) => countUp(n, n.dataset.count));
    lineChart($('#chart-line', view), { labels: a.series.map((d) => label(d.date)), series: [{ label: 'Sent', color: '#5B5BF0', values: a.series.map((d) => d.sent) }, { label: 'Replies', color: '#22C55E', values: a.series.map((d) => d.replies) }] });
    barChart($('#chart-bar', view), { labels: a.series.map((d) => label(d.date)), values: a.series.map((d) => d.sent), label: 'sent', color: '#8B5CF6' });
    const f = a.funnel;
    setHTML($('#funnel', view), f.enrolled + f.sent + f.replied ? funnel([{ label: 'Enrolled', value: f.enrolled }, { label: 'Emailed', value: f.sent }, { label: 'Replied', value: f.replied }, { label: 'Meeting', value: f.meeting }, { label: 'Won', value: f.won }])
      : empty({ icon: 'filter', title: 'No funnel yet', text: 'Enrol leads in a campaign to see how they progress.', actions: [{ label: 'Create a campaign', href: '#/campaigns' }] }));
  };
  render();
  on(view, 'click', '[data-range]', async (e, b) => {
    range = +b.dataset.range;
    try { data = await load(); if (!destroyed) { render(); $(`[data-range="${range}"]`, view).focus(); } } catch (x) { toast(x.message, 'err'); }
  });
  on(view, 'click', '[data-act="dismiss-ob"]', async () => { await run(() => api.put('/settings', { onboarding_done: true })); await refresh(['settings']); render(); });
  return { destroy() { destroyed = true; } };
}
