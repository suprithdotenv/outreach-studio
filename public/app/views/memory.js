// Memory: sponsors from your earlier events, carry them over, and export a handover for the next committee.
import { api } from '../api.js';
import { html, setHTML, ic, on, busy, toast, empty } from '../ui.js';
import { eventHead, rupees } from './eventTabs.js';

const REL = { sponsor: 'Sponsored you', declined: 'Declined', talked: 'Talked to you', contacted: 'Contacted, no reply' };

export async function mount(root, { id }) {
  const { event: ev } = await api.get('/events/' + id);
  const { past } = await api.get(`/events/${id}/memory`);
  setHTML(root, html`${eventHead(ev, 'memory', html`<button type="button" class="btn" id="ho">${ic('file', 'icon-sm')} Handover notes</button>`)}
    ${past.length ? past.map((p) => html`<section class="card card-pad section-card"><div class="row-wrap"><h2 class="grow">${p.event.name}</h2><button type="button" class="btn btn-primary btn-sm" data-carry="${p.event.id}">Carry over past sponsors</button></div>
      <ul class="plain">${p.sponsors.map((s) => html`<li class="row-wrap"><b>${s.name}</b><span class="pill">${REL[s.relation]}</span>${s.amount ? html`<span>${rupees(s.amount)}</span>` : ''}${s.already_here ? html`<span class="muted">already in this event</span>` : ''}${s.notes.length ? html`<span class="muted">${s.notes[s.notes.length - 1]}</span>` : ''}</li>`)}</ul></section>`)
      : empty({ icon: 'layers', title: 'No history yet', text: 'After you contact sponsors in another event, their outcomes and your notes show up here so you can start the next event with them.' })}`);
  on(root, 'click', '[data-carry]', (e, b) => busy(b, async () => { try { const r = await api.post(`/events/${id}/carry-over`, { from_event_id: b.dataset.carry }); toast(r.message); location.hash = `#/events/${id}/prospects`; } catch (x) { toast(x.message, 'err'); } }));
  on(root, 'click', '#ho', (e, b) => busy(b, async () => { const r = await api.get(`/events/${id}/handover`); const blob = new Blob([r.markdown], { type: 'text/markdown' }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `handover-${ev.name.replace(/\W+/g, '-')}.md`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 3000); }));
}
