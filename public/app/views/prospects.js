// Sponsors tab: run research, ranked prospects with scores, reasons and source links, portfolio mix, user corrections.
import { api } from '../api.js';
import { html, setHTML, ic, on, $, busy, toast, banner, empty, openMenu, cap } from '../ui.js';
import { eventHead, rupees } from './eventTabs.js';

const TIERS = { micro: 'Micro / local', small: 'Small business', mid: 'Mid-size', large: 'Large brand', csr: 'CSR / foundation' };
const bandBadge = (b, s) => html`<span class="badge ${b === 'high' ? 'b-ok' : b === 'medium' ? 'b-info' : 'b-warn'}">${cap(b || '-')} fit${s != null ? ' · ' + s : ''}</span>`;
const safeUrl = (u) => (/^https:\/\//i.test(u || '') ? u : '');
const ROLE = { core: 'Core', stretch: 'Stretch', explore: 'Explore' };
const CH = { marketplace: 'Reachwise brand inbox', walk_in: 'Walk in', email: 'Email', form: 'Online form', campus_programme: 'Campus programme', phone: 'Phone call', none: 'No route yet' };

export async function mount(root, { id }) {
  const [{ event: ev }, rstatus] = await Promise.all([api.get('/events/' + id), api.get('/research/status')]);
  let rows = []; let portfolio = null; let job = null; let timer = null; let open = new Set();
  const load = async () => { rows = await api.get(`/events/${id}/prospects`); };
  await load();

  const reasonList = (r) => html`<ul class="reasons">${(r.reasons || []).map((x) => html`<li class="${x.weight < 0 ? 'neg' : ''}">${x.text}${safeUrl(x.url) ? html` <a href="${x.url}" target="_blank" rel="noopener noreferrer">source</a>` : ''}${x.by === 'ai' ? html` <span class="badge">AI</span>` : ''}</li>`)}</ul>`;
  const routeBadge = (r) => (r.confidence === 'invalid' ? html`<span class="badge b-danger">Invalid</span>` : r.verified ? html`<span class="badge b-ok">Verified</span>` : r.confidence === 'low' ? html`<span class="badge b-warn">Low confidence</span>` : html`<span class="badge b-info">${cap(r.confidence || 'unverified')} confidence</span>`);
  const routeList = (r) => html`<p class="muted mt-2"><b>Contact routes</b> (official pages first, never guessed)</p><ul class="reasons">${(r.routes || []).length ? (r.routes || []).map((x) => html`<li>${x.type === 'form' || x.type === 'page' || x.type === 'programme' ? (safeUrl(x.value) ? html`<a href="${x.value}" target="_blank" rel="noopener noreferrer">${x.label || x.type}</a>` : x.label || x.type) : html`${x.label || x.type}: ${x.value}`} ${routeBadge(x)}${x.check ? html`<div class="muted">${x.check}</div>` : ''}${safeUrl(x.source_url) ? html` <a href="${x.source_url}" target="_blank" rel="noopener noreferrer">source</a>` : ''}</li>`) : html`<li class="neg">No route found yet</li>`}</ul>${r.email ? html`<p class="muted">Sending to: ${r.email}</p>` : ''}`;
  const draw = () => {
    const searching = job && ['queued', 'running'].includes(job.status);
    setHTML(root, html`${eventHead(ev, 'prospects')}
      ${rstatus.mode === 'demo' ? banner('warn', 'Demo data: no web-search provider is configured, so sponsors come from a fictional Bangalore sample (marked Demo). Set ANTHROPIC_API_KEY on the server for real research.') : ''}
      ${rstatus.mode === 'unavailable' ? banner('danger', 'No research provider is configured on this server.') : ''}
      <div class="card card-pad"><div class="row-wrap gap-3">
        <label for="n-count">How many</label><select class="select" id="n-count"><option>5</option><option selected>10</option><option>15</option><option>25</option></select>
        <label class="row-wrap"><input type="checkbox" id="n-nobig"> No big brands</label>
        <input class="input grow" id="n-hint" maxlength="300" placeholder="Optional hint, e.g. food and fitness brands near campus" aria-label="Search hint">
        <button type="button" class="btn btn-primary" data-act="find" ${searching || rstatus.mode === 'unavailable' ? 'disabled' : ''}>${ic('search', 'icon-sm')} ${rows.length ? 'Find more sponsors' : 'Find sponsors'}</button>
        <button type="button" class="btn" data-act="portfolio" ${rows.length ? '' : 'disabled'}>${ic('target', 'icon-sm')} Suggest a portfolio</button></div>
        ${searching ? html`<p class="muted mt-2">Researching... this can take a minute with live web search.</p>` : ''}
        ${job && job.status === 'done' && job.result && job.result.message ? html`<p class="muted mt-2">${job.result.message}</p>` : ''}
        ${job && job.status === 'failed' ? banner('danger', job.error || 'The search failed') : ''}</div>
      ${portfolio ? html`<div class="card card-pad mt-3"><h2>Suggested mix</h2><p>${portfolio.summary}. Expected total <b>${rupees(portfolio.expected_total)}</b>${portfolio.coverage != null ? html` against your target of ${rupees(portfolio.target)} (${portfolio.coverage}% covered)` : ''}. Expected values are estimates, not promises.</p></div>` : ''}
      ${rows.length ? html`<div class="card mt-3"><div class="table-wrap"><table class="tbl cardify"><thead><tr><th scope="col">Sponsor</th><th scope="col">Fit</th><th scope="col">Realistic ask</th><th scope="col">Can / will / reply</th><th scope="col">Best route</th><th scope="col">Why</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead><tbody>
        ${rows.map((r) => html`<tr class="${r.user_feedback === 'closed' ? 'dim' : ''}"><td><b>${r.name}</b> ${r.company_info && r.company_info.source === 'demo' ? html`<span class="badge b-warn">Demo</span>` : ''}${r.portfolio_role ? html` <span class="badge b-primary">${ROLE[r.portfolio_role]}</span>` : ''}${r.user_feedback === 'great' ? html` <span class="badge b-ok">Great pick</span>` : ''}${r.user_feedback === 'closed' ? html` <span class="badge">Closed</span>` : ''}
          <div class="muted">${TIERS[r.tier] || r.tier || ''}${r.industry ? ' · ' + r.industry : ''}${r.location ? ' · ' + r.location : ''}</div></td>
          <td>${bandBadge(r.fit_band, r.lead_score)}</td>
          <td>${r.ask_max ? html`${rupees(r.ask_min)} to ${rupees(r.ask_max)}` : ''}<div class="muted">expected ${rupees(r.expected_value)}</div></td>
          <td class="nums">${r.capacity_score ?? '-'} / ${r.willingness_score ?? '-'} / ${r.reply_score ?? '-'}</td>
          <td>${CH[r.channel_best] || r.channel_best || ''}<div class="muted">${r.route_confidence && r.route_confidence !== 'none' ? r.route_confidence + ' confidence' : ''}</div></td>
          <td>${open.has(r.id) ? html`${reasonList(r)}${routeList(r)}` : html`<button type="button" class="btn btn-sm" data-why="${r.id}">${ic('eye', 'icon-sm')} Why (${(r.reasons || []).length})</button>`}</td>
          <td><button type="button" class="btn btn-sm btn-icon" data-more="${r.id}" aria-label="Corrections and actions for ${r.name}">${ic('more', 'icon-sm')}</button></td></tr>`)}
      </tbody></table></div></div>` : empty({ icon: 'search', title: 'No sponsors yet', text: 'Run a search to get a ranked list of who can and will back this event.' })}`);
  };
  draw();

  const poll = () => { clearTimeout(timer); timer = setTimeout(async () => {
    if (!root.isConnected) return;
    try { job = await api.get('/research/jobs/' + job.id); } catch (e) { return; }
    if (['queued', 'running'].includes(job.status)) { poll(); return; }
    await load(); draw(); if (job.status === 'done') toast(`Added ${job.result.added} sponsors`);
  }, 1500); };

  on(root, 'click', '[data-act="find"]', async () => {
    try {
      const r = await api.post(`/events/${id}/discover`, { count: Number($('#n-count', root).value), hint: $('#n-hint', root).value.trim(), no_big_brands: $('#n-nobig', root).checked });
      job = { id: r.id, status: r.status }; draw(); poll();
    } catch (e) { toast(e.message, 'err'); if (e.data && e.data.details && e.data.details.job_id) { job = { id: e.data.details.job_id, status: 'running' }; draw(); poll(); } }
  });
  on(root, 'click', '[data-act="portfolio"]', (e, btn) => busy(btn, async () => { portfolio = await api.post(`/events/${id}/portfolio`); await load(); draw(); }));
  on(root, 'click', '[data-why]', (e, btn) => { open.add(btn.dataset.why); draw(); });
  on(root, 'click', '[data-more]', (e, btn) => {
    const r = rows.find((x) => x.id === btn.dataset.more);
    const fb = async (feedback, extra = {}) => { try { await api.patch(`/events/${id}/prospects/${r.id}/feedback`, { feedback, ...extra }); await load(); draw(); toast('Thanks, noted'); } catch (x) { toast(x.message, 'err'); } };
    openMenu(btn, [
      { label: 'Great pick', icon: 'star', onClick: () => fb('great') },
      { label: 'They are closed / said no', icon: 'ban', onClick: () => fb('closed') },
      { heading: 'Wrong tier? Pick the right one' },
      ...Object.entries(TIERS).filter(([k]) => k !== r.tier).map(([k, label]) => ({ label, icon: 'tag', onClick: () => fb('wrong_tier', { tier: k }) })),
      { sep: true },
      ...((r.routes || []).some((x) => x.type === 'marketplace') ? [{ label: 'Send proposal to their brand inbox', icon: 'send', onClick: async () => { try { const slug = r.routes.find((x) => x.type === 'marketplace').value; await api.post(`/marketplace/events/${id}/propose`, { slug, lead_id: r.id }); await load(); draw(); toast('Proposal sent to their inbox'); } catch (x) { toast(x.message, 'err'); } } }] : []),
      { label: 'Verify contact routes', icon: 'shield', onClick: async () => { try { const v = await api.post(`/events/${id}/prospects/${r.id}/verify`); open.add(r.id); await load(); draw(); toast(v.demo ? 'Demo data: routes are not checked over the network' : 'Routes checked'); } catch (x) { toast(x.message, 'err'); } } },
      { label: 'Find more routes', icon: 'link', onClick: async () => { try { const v = await api.post(`/events/${id}/prospects/${r.id}/find-route`); open.add(r.id); await load(); draw(); toast(v.note || `${v.added} new routes`, v.added ? 'ok' : 'info'); } catch (x) { toast(x.message, 'err'); } } },
      ...(r.routes || []).filter((x) => x.type === 'email' && x.confidence !== 'invalid').map((x) => ({ label: `Use ${x.value} for sending`, icon: 'mail', onClick: async () => { try { await api.post(`/events/${id}/prospects/${r.id}/use-email`, { email: x.value }); await load(); draw(); toast('Email set on this sponsor'); } catch (e2) { toast(e2.message, 'err'); } } })),
      { sep: true },
      { label: 'More like this', icon: 'search', onClick: async () => { try { const j = await api.post(`/events/${id}/discover`, { count: 10, more_like_company_id: r.company_id, hint: `similar to ${r.name}` }); job = { id: j.id, status: j.status }; draw(); poll(); } catch (x) { toast(x.message, 'err'); } } },
      { label: 'Clear my feedback', onClick: () => fb('clear') },
    ], { align: 'right' });
  });
  return { destroy() { clearTimeout(timer); } };
}
