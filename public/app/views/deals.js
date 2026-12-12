// Deal room: pipeline board per event, with a deal drawer (notes, suggested replies, stage and amount).
import { api } from '../api.js';
import { html, setHTML, ic, on, busy, toast, empty, openDrawer, fmtDate, banner } from '../ui.js';
import { eventHead, rupees } from './eventTabs.js';

const LABEL = { researched: 'Researched', contacted: 'Contacted', replied: 'Replied', negotiating: 'Negotiating', confirmed: 'Confirmed', paid: 'Paid', delivered: 'Delivered', lost: 'Lost' };

export async function mount(root, { id }) {
  const { event: ev } = await api.get('/events/' + id);
  let d;
  try { d = await api.get(`/events/${id}/deals`); } catch (e) {
    setHTML(root, html`${eventHead(ev, 'deals')}${empty({ icon: 'layers', title: 'The deal room is part of the Club plan', text: e.message, action: html`<a class="btn btn-primary" href="#/pricing">See plans</a>` })}`); return;
  }
  const draw = () => {
    const pct = d.target ? Math.min(100, Math.round((d.raised / d.target) * 100)) : 0;
    setHTML(root, html`${eventHead(ev, 'deals')}
      <div class="stat-row"><div class="stat"><span class="muted">Raised (confirmed+)</span><b class="num">${rupees(d.raised)}</b></div><div class="stat"><span class="muted">Received (paid)</span><b class="num">${rupees(d.paid)}</b></div>${d.target ? html`<div class="stat grow"><span class="muted">Target ${rupees(d.target)} (${pct}%)</span><div class="progress" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span data-w="${pct}"></span></div></div>` : ''}</div>
      <div class="board">${d.stages.map((s) => html`<section class="col" aria-label="${LABEL[s]}"><h3>${LABEL[s]} <span class="pill">${d.columns[s].length}</span></h3>
        ${d.columns[s].map((l) => html`<button type="button" class="deal-card" data-deal="${l.id}"><b>${l.company || l.name}</b><span class="muted">${l.tier || ''}${l.deal_amount ? ' · ' + rupees(l.deal_amount) : l.ask_max ? ' · ask up to ' + rupees(l.ask_max) : ''}</span></button>`)}</section>`)}</div>`);
    root.querySelectorAll('[data-w]').forEach((n) => { n.style.width = n.dataset.w + '%'; });
  };
  draw();
  const reload = async () => { d = await api.get(`/events/${id}/deals`); draw(); };

  async function openDeal(leadId) {
    const drawer = openDrawer({ title: 'Deal', body: html`<div class="pad">Loading…</div>` });
    const render = async (suggestion) => {
      const { lead, notes } = await api.get(`/events/${id}/deals/${leadId}/notes`);
      drawer.setBody(html`<div class="drawer-head"><h2>${lead.company || lead.name}</h2><button type="button" class="btn btn-ghost btn-icon" data-x aria-label="Close">${ic('x')}</button></div>
        <div class="pad"><div class="field"><label for="dl-stage">Stage</label><select class="select" id="dl-stage">${d.stages.map((s) => html`<option value="${s}" ${s === lead.deal_stage ? 'selected' : ''}>${LABEL[s]}</option>`)}</select></div>
        <div class="field"><label for="dl-amt">Agreed amount (Rs)</label><input class="input" id="dl-amt" type="number" min="0" value="${lead.deal_amount || ''}"></div>
        <div class="field"><label for="dl-kind">In-kind support</label><input class="input" id="dl-kind" maxlength="300" value="${lead.deal_in_kind || ''}" placeholder="e.g. 200 snack boxes"></div>
        <button type="button" class="btn btn-primary" id="dl-save">Save deal</button>
        <h3 class="mt-4">Their reply</h3><p class="muted">Paste what they wrote. You get a suggested answer to edit and send yourself; nothing is sent from here.</p>
        <textarea class="textarea" id="dl-in" rows="4" maxlength="4000" aria-label="Their reply"></textarea><button type="button" class="btn mt-2" id="dl-sug">${ic('sparkles', 'icon-sm')} Suggest a reply</button>
        ${suggestion ? html`<div class="card card-pad mt-3"><p class="muted">${suggestion.note} (${suggestion.by}, safety ${suggestion.safety})</p><textarea class="textarea" id="dl-sugtext" rows="8" aria-label="Suggested reply">${suggestion.text}</textarea><button type="button" class="btn btn-sm mt-2" id="dl-copy">${ic('copy', 'icon-sm')} Copy</button></div>` : ''}
        <h3 class="mt-4">Notes and history</h3><div class="row"><input class="input grow" id="dl-note" maxlength="500" placeholder="Add a note" aria-label="Add a note"><button type="button" class="btn" id="dl-addnote">Add</button></div>
        <ul class="timeline mt-2">${[...notes].reverse().map((n) => html`<li><span class="muted">${fmtDate(n.created_at)} · ${n.author} · ${n.kind}</span><p>${n.body}</p></li>`)}</ul></div>`);
      const q = (s) => drawer.el.querySelector(s);
      q('#dl-save').onclick = (e) => busy(e.currentTarget, async () => { try { await api.patch(`/events/${id}/deals/${leadId}`, { stage: q('#dl-stage').value, amount: q('#dl-amt').value || undefined, in_kind: q('#dl-kind').value }); toast('Saved'); await reload(); await render(); } catch (x) { toast(x.message, 'err'); } });
      q('#dl-sug').onclick = (e) => busy(e.currentTarget, async () => { try { const s = await api.post(`/events/${id}/deals/${leadId}/suggest-reply`, { incoming: q('#dl-in').value }); await reload(); await render(s); } catch (x) { toast(x.message, 'err'); } });
      q('#dl-addnote').onclick = (e) => busy(e.currentTarget, async () => { const v = q('#dl-note').value.trim(); if (!v) return; await api.post(`/events/${id}/deals/${leadId}/notes`, { body: v }); await render(); });
      const c = q('#dl-copy'); if (c) c.onclick = () => navigator.clipboard.writeText(q('#dl-sugtext').value).then(() => toast('Copied'));
    };
    await render();
  }
  on(root, 'click', '[data-deal]', (e, b) => openDeal(b.dataset.deal));
}
