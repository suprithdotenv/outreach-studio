// Admin metrics: reply rate, yes rate and rupees raised across all organisations.
import { api } from '../api.js';
import { html, setHTML, ic, errorState } from '../ui.js';

const rs = (n) => 'Rs ' + Number(n || 0).toLocaleString('en-IN');
const p = (v) => (v == null ? '-' : v + '%');
export async function mount(root) {
  let m; try { m = await api.get('/admin/metrics'); } catch (e) { setHTML(root, errorState(e.message)); return; }
  const t = m.totals;
  const table = (title, rows) => html`<section class="card card-pad section-card"><h2>${title}</h2><div class="table-wrap"><table class="tbl"><thead><tr><th scope="col">Group</th><th scope="col">Prospects</th><th scope="col">Contacted</th><th scope="col">Reply rate</th><th scope="col">Yes rate</th><th scope="col">Raised</th></tr></thead><tbody>${rows.map((r) => html`<tr><td>${r.key}</td><td class="num">${r.prospects}</td><td class="num">${r.contacted}</td><td class="num">${p(r.reply_rate)}</td><td class="num">${p(r.yes_rate)}</td><td class="num">${rs(r.raised)}</td></tr>`)}</tbody></table></div></section>`;
  setHTML(root, html`<div class="page-head"><div><h1>Metrics</h1><p>All organisations, from the deal records and the outreach log. Updated ${new Date(m.generated_at).toLocaleTimeString()}.</p></div></div>
    <div class="stat-row"><div class="stat"><span class="muted">Organisations</span><b class="num">${t.organisations}</b></div><div class="stat"><span class="muted">Events</span><b class="num">${t.events}</b></div><div class="stat"><span class="muted">Contacted</span><b class="num">${t.contacted}</b></div><div class="stat"><span class="muted">Reply rate</span><b class="num">${p(t.reply_rate)}</b></div><div class="stat"><span class="muted">Yes rate</span><b class="num">${p(t.yes_rate)}</b></div><div class="stat"><span class="muted">Rupees raised</span><b class="num">${rs(t.raised)}</b></div></div>
    ${table('By sponsor tier', m.by_tier)}${table('By best contact channel', m.by_channel)}${table('By event type', m.by_segment)}${table('By source', m.by_source)}
    <section class="card card-pad section-card"><h2>Drafts and prompts</h2><p class="muted">${m.drafts.sent} emails sent; ${m.drafts.edited_before_send} edited before sending (${p(m.drafts.edit_rate)}).</p>
      <ul class="plain">${m.prompt_versions.map((v) => html`<li><b>${v.model}</b>: ${v.sent} sent, ${v.replied} replied (${p(v.reply_rate)})</li>`)}</ul></section>`);
}
