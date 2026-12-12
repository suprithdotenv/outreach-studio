// Events list + new event (segment presets).
import { api } from '../api.js';
import { html, setHTML, ic, on, empty, busy, toast, banner, openModal, cap } from '../ui.js';
import { go } from '../router.js';
import { rupees } from './eventTabs.js';

export async function mount(root) {
  const [events, presets, org] = await Promise.all([api.get('/events'), api.get('/events/presets'), api.get('/orgs/me')]);
  const draw = () => setHTML(root, html`<div class="page-head"><div><h1>Events</h1><p>Each event is one sponsorship brief. Describe it once; Reachwise finds who can back it, writes the pitch and tracks the deal.</p></div>
    <div class="actions"><button type="button" class="btn btn-primary" data-act="new">${ic('plus', 'icon-sm')} New event</button></div></div>
    ${events.length ? html`<div class="card"><div class="table-wrap"><table class="tbl cardify"><thead><tr><th scope="col">Event</th><th scope="col">Segment</th><th scope="col">City</th><th scope="col">Date</th><th scope="col">Sponsors</th><th scope="col">Raised</th><th scope="col">Status</th></tr></thead><tbody>
      ${events.map((e) => html`<tr><td><a href="#/events/${e.id}"><b>${e.name}</b></a></td><td>${cap(e.segment)}</td><td>${e.city || ''}</td><td>${e.event_date || ''}</td><td>${e.prospects} (${e.confirmed} confirmed)</td><td>${rupees(e.raised) || '-'}${e.target_amount ? html`<div class="muted">of ${rupees(e.target_amount)}</div>` : ''}</td><td><span class="badge">${cap(e.status)}</span></td></tr>`)}</tbody></table></div></div>`
    : empty({ icon: 'calendar', title: 'No events yet', text: 'Start with a five-minute chat about your event. You will get a ranked list of sponsors who can say yes at your scale.', actions: [{ label: 'Create your first event', act: 'new' }] })}
    <p class="muted mt-3">${org.org.name} · ${org.org.plan} plan</p>`);
  draw();
  const newEvent = () => {
    const m = openModal({ title: 'What are you raising sponsorship for?', size: 'lg', body: html`${org.workspaces.length ? html`<div class="field"><label for="ws-pick">Client</label><select class="select" id="ws-pick"><option value="">No client (my own event)</option>${org.workspaces.map((w) => html`<option value="${w.id}">${w.name}</option>`)}</select></div>` : ''}<div class="preset-grid">${presets.map((p) => html`<button type="button" class="preset" data-seg="${p.key}"><b>${p.label}</b><span class="muted">${p.hint}</span></button>`)}</div><div id="pe" class="form-error hide" role="alert"></div>`, footer: html`<button type="button" class="btn" data-x>Cancel</button>` });
    m.el.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-seg]'); if (!b) return;
      try { const r = await api.post('/events', { segment: b.dataset.seg, workspace_id: (m.el.querySelector('#ws-pick') || {}).value || undefined }); m.close(); go('events/' + r.event.id); } catch (x) { const el = m.el.querySelector('#pe'); el.textContent = x.message; el.classList.remove('hide'); }
    });
  };
  on(root, 'click', '[data-act="new"]', newEvent);
}
