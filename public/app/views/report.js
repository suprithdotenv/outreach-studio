// Sponsor reports: results, photos (links), PDF and a shareable link.
import { api, downloadFile } from '../api.js';
import { html, setHTML, ic, on, busy, toast, empty } from '../ui.js';
import { eventHead } from './eventTabs.js';

export async function mount(root, { id }) {
  const { event: ev } = await api.get('/events/' + id);
  let d;
  try { d = await api.get(`/events/${id}/reports`); } catch (e) { setHTML(root, html`${eventHead(ev, 'report')}${empty({ icon: 'file', title: 'Sponsor reports are part of the Fest / Organiser plan', text: e.message, action: html`<a class="btn btn-primary" href="#/pricing">See plans</a>` })}`); return; }
  const draw = () => setHTML(root, html`${eventHead(ev, 'report')}
    <section class="card card-pad section-card"><h2>New report</h2><p class="muted">Enter the real numbers. Reports show only what you type here and your tracked deliverables.</p>
      <div class="form-grid"><div class="field"><label for="rp-for">For</label><select class="select" id="rp-for"><option value="">Everyone (event-wide)</option>${d.sponsors.map((s) => html`<option value="${s.id}">${s.company || s.name}</option>`)}</select></div>
      <div class="field"><label for="rp-att">Attendance</label><input class="input" id="rp-att" type="number" min="0"></div><div class="field"><label for="rp-reach">Social reach</label><input class="input" id="rp-reach" type="number" min="0"></div>
      <div class="field full"><label for="rp-sum">Summary</label><textarea class="textarea" id="rp-sum" rows="3" maxlength="3000"></textarea></div>
      <div class="field full"><label for="rp-ph">Photo links, one per line (https://…)</label><textarea class="textarea" id="rp-ph" rows="3"></textarea></div></div>
      <button type="button" class="btn btn-primary" id="rp-make">Create report</button></section>
    ${d.reports.length ? d.reports.map((r) => { const s = d.sponsors.find((x) => x.id === r.lead_id); return html`<section class="card card-pad section-card"><div class="row-wrap"><h3 class="grow">${s ? (s.company || s.name) : 'Event-wide report'}</h3>
      <button type="button" class="btn btn-sm" data-pdf="${r.id}">${ic('file', 'icon-sm')} Make PDF</button>
      <button type="button" class="btn btn-sm ${r.published ? '' : 'btn-primary'}" data-pub="${r.id}" data-on="${r.published ? '' : '1'}">${r.published ? 'Stop sharing' : 'Share link'}</button></div>
      ${r.share_url ? html`<p><a href="${r.share_url}" target="_blank" rel="noopener noreferrer">${r.share_url}</a> <button type="button" class="btn btn-sm" data-copy="${r.share_url}">${ic('copy', 'icon-sm')}</button></p>` : html`<p class="muted">Not shared. Anyone with the link can read a shared report.</p>`}</section>`; }) : ''}`);
  draw();
  const reload = async () => { d = await api.get(`/events/${id}/reports`); draw(); };
  const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, 'err'); } };
  on(root, 'click', '#rp-make', (e, b) => busy(b, guard(async () => {
    const q = (s) => root.querySelector(s).value; const stats = {}; if (q('#rp-att')) stats.attendance = Number(q('#rp-att')); if (q('#rp-reach')) stats.reach = Number(q('#rp-reach'));
    const photos = q('#rp-ph').split('\n').map((x) => x.trim()).filter(Boolean).map((url) => ({ url }));
    await api.post(`/events/${id}/reports`, { lead_id: q('#rp-for') || undefined, stats, photos, summary: q('#rp-sum') || undefined }); await reload(); toast('Report created');
  })));
  on(root, 'click', '[data-pdf]', (e, b) => busy(b, guard(async () => { const r = await api.post(`/events/${id}/reports/${b.dataset.pdf}/pdf`, {}); await downloadFile(`/documents/${r.document_id}/download`, 'sponsor-report.pdf'); })));
  on(root, 'click', '[data-pub]', (e, b) => busy(b, guard(async () => { await api.patch(`/events/${id}/reports/${b.dataset.pub}`, { published: !!b.dataset.on }); await reload(); })));
  on(root, 'click', '[data-copy]', (e, b) => navigator.clipboard.writeText(b.dataset.copy).then(() => toast('Link copied')));
}
