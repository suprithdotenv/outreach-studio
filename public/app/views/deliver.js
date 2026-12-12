// Deliverables tracker: what you promised each confirmed sponsor, who owns it, and proof.
import { api } from '../api.js';
import { html, setHTML, ic, on, busy, toast, empty } from '../ui.js';
import { eventHead } from './eventTabs.js';

export async function mount(root, { id }) {
  const { event: ev } = await api.get('/events/' + id);
  let d;
  try { d = await api.get(`/events/${id}/deliverables`); } catch (e) { setHTML(root, html`${eventHead(ev, 'deliver')}${empty({ icon: 'layers', title: 'Deliverables are part of the Fest / Organiser plan', text: e.message, action: html`<a class="btn btn-primary" href="#/pricing">See plans</a>` })}`); return; }
  const draw = () => setHTML(root, html`${eventHead(ev, 'deliver')}
    ${!d.sponsors.length ? empty({ icon: 'users', title: 'No confirmed sponsors yet', text: 'When a sponsor reaches Confirmed in the deal room, add what you promised them here.' }) : d.sponsors.map((s) => {
      const items = d.items.filter((i) => i.lead_id === s.id);
      return html`<section class="card card-pad section-card"><div class="row-wrap"><h2 class="grow">${s.company || s.name}</h2><span class="pill">${items.filter((i) => i.status === 'done').length}/${items.length} done</span>
        ${d.offer.length ? html`<button type="button" class="btn btn-sm" data-seed="${s.id}">Add from my offer list</button>` : ''}</div>
        ${items.length ? html`<ul class="plain">${items.map((i) => html`<li class="row-wrap"><select class="select" data-st="${i.id}" aria-label="Status of ${i.title}">${['todo', 'doing', 'done'].map((x) => html`<option value="${x}" ${x === i.status ? 'selected' : ''}>${x === 'todo' ? 'To do' : x === 'doing' ? 'Doing' : 'Done'}</option>`)}</select>
          <span class="grow">${i.title}</span><input class="input" data-proof="${i.id}" placeholder="Proof link (https://…)" value="${i.proof_url || ''}" aria-label="Proof link for ${i.title}"><button type="button" class="btn btn-sm btn-danger" data-rm="${i.id}" aria-label="Remove">${ic('trash', 'icon-sm')}</button></li>`)}</ul>` : html`<p class="muted">Nothing tracked yet.</p>`}
        <div class="row mt-2"><input class="input grow" data-new="${s.id}" maxlength="300" placeholder="Add a deliverable, e.g. Logo on stage banner" aria-label="New deliverable"><button type="button" class="btn" data-add="${s.id}">Add</button></div></section>`; })}`);
  draw();
  const reload = async () => { d = await api.get(`/events/${id}/deliverables`); draw(); };
  const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, 'err'); } };
  on(root, 'click', '[data-seed]', (e, b) => busy(b, guard(async () => { await api.post(`/events/${id}/deliverables`, { lead_id: b.dataset.seed, from_offer: true }); await reload(); })));
  on(root, 'click', '[data-add]', (e, b) => busy(b, guard(async () => { const v = root.querySelector(`[data-new="${b.dataset.add}"]`).value.trim(); if (!v) return; await api.post(`/events/${id}/deliverables`, { lead_id: b.dataset.add, title: v }); await reload(); })));
  on(root, 'click', '[data-rm]', (e, b) => busy(b, guard(async () => { await api.del(`/events/${id}/deliverables/${b.dataset.rm}`); await reload(); })));
  on(root, 'change', '[data-st]', guard(async (e, s) => { await api.patch(`/events/${id}/deliverables/${s.dataset.st}`, { status: s.value }); await reload(); }));
  on(root, 'change', '[data-proof]', guard(async (e, i) => { await api.patch(`/events/${id}/deliverables/${i.dataset.proof}`, { proof_url: i.value.trim() }); toast('Saved'); }));
}
