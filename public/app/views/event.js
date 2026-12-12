// Brief builder: chat on the left, live event profile with confidence on the right.
import { api } from '../api.js';
import { html, setHTML, ic, on, $, busy, toast, banner, openModal, cap } from '../ui.js';
import { eventHead, rupees } from './eventTabs.js';
import { go } from '../router.js';

const LABELS = [['name', 'Name'], ['segment', 'Segment'], ['event_type', 'Type'], ['city', 'City'], ['event_date', 'Event date'], ['money_needed_by', 'Money needed by'], ['audience', 'Audience'], ['target_amount', 'Raising'], ['ask_type', 'Ask'], ['offer', 'Offer to sponsors'], ['constraints', 'Constraints'], ['credibility', 'Credibility']];
const show = (ev, k) => {
  const v = ev[k];
  if (k === 'audience') return [v && v.size ? `${Number(v.size).toLocaleString('en-IN')} people` : '', v && v.age ? `age ${v.age}` : '', v && v.interests ? v.interests.join(', ') : ''].filter(Boolean).join(' · ');
  if (Array.isArray(v)) return v.join(', ');
  if (k === 'target_amount') return rupees(v);
  if (k === 'segment' || k === 'ask_type') return cap(v);
  return v == null ? '' : String(v);
};
const confBadge = (ev, k) => {
  if (!show(ev, k)) return html`<span class="badge b-warn">Missing</span>`;
  const c = (ev.field_confidence || {})[k];
  return c >= 0.9 ? html`<span class="badge b-ok">Confirmed</span>` : c >= 0.6 ? html`<span class="badge b-info">Likely</span>` : html`<span class="badge b-warn">Unsure</span>`;
};

export async function mount(root, { id }) {
  let st = await api.get('/events/' + id);
  const draw = () => {
    const ev = st.event;
    setHTML(root, html`${eventHead(ev, '', html`<button type="button" class="btn" data-act="import">${ic('upload', 'icon-sm')} Paste a past deck or page</button><a class="btn btn-primary" href="#/events/${ev.id}/prospects">${ic('search', 'icon-sm')} Find sponsors</a>`)}
      ${st.reality ? banner('warn', st.reality.message) : ''}
      <div class="split mt-3"><section class="card chat-card" aria-label="Brief chat"><div class="chat" id="chat" role="log" aria-live="polite">
        ${(ev.chat || []).map((m) => html`<div class="msg ${m.role}"><p>${m.text}</p></div>`)}</div>
        <form id="chat-form" class="chat-form" novalidate><label class="sr-only" for="chat-in">Your message</label>
          <textarea class="textarea" id="chat-in" rows="2" maxlength="2000" placeholder="${st.next ? st.next.question : 'Add anything else, or move on to finding sponsors'}"></textarea>
          <button class="btn btn-primary" type="submit">${ic('send', 'icon-sm')} Send</button></form></section>
        <aside class="card card-pad" aria-label="Event profile"><div class="row between"><h2>Event profile</h2><button type="button" class="btn btn-sm" data-act="edit">${ic('edit', 'icon-sm')} Edit</button></div>
          <p class="muted">${st.source ? `Read by ${st.source === 'rules' ? 'built-in rules (no AI configured)' : st.source}. ` : ''}Correct anything that is wrong: corrections are remembered.</p>
          <dl class="profile">${LABELS.map(([k, label]) => html`<dt>${label}</dt><dd>${show(ev, k) || html`<span class="muted">not set</span>`} ${confBadge(ev, k)}</dd>`)}</dl>
          ${st.next ? html`<p class="muted">Still unclear: <b>${st.next.field.replace(/_/g, ' ')}</b></p>` : banner('ok', 'The brief is complete.')}</aside></div>`);
    const c = $('#chat', root); if (c) c.scrollTop = c.scrollHeight;
  };
  draw();

  on(root, 'submit', '#chat-form', async (e) => {
    e.preventDefault();
    const ta = $('#chat-in', root); const message = ta.value.trim(); if (!message) return;
    const btn = $('#chat-form button', root);
    await busy(btn, async () => { st = { ...(await api.post(`/events/${id}/turn`, { message })) }; draw(); });
  });
  on(root, 'click', '[data-act="import"]', () => {
    const m = openModal({ title: 'Pre-fill from text', body: html`<p class="muted">Paste last year's sponsorship deck text, a sponsor list or your college page. Only the text you paste is used.</p><textarea class="textarea" id="imp" rows="8" maxlength="20000"></textarea>`, footer: html`<button type="button" class="btn" data-x>Cancel</button><button type="button" class="btn btn-primary" id="imp-go">Read it</button>` });
    m.el.querySelector('#imp-go').addEventListener('click', (e) => busy(e.currentTarget, async () => { st = await api.post(`/events/${id}/import`, { text: m.el.querySelector('#imp').value }); m.close(); draw(); toast(`Filled in: ${st.extracted.join(', ') || 'nothing new found'}`, st.extracted.length ? 'ok' : 'info'); }));
  });
  on(root, 'click', '[data-act="edit"]', () => {
    const ev = st.event;
    const m = openModal({ title: 'Edit event profile', size: 'lg', body: html`<form id="ef" class="form-grid" novalidate>
      <div class="field full"><label for="ef-name">Name</label><input class="input" id="ef-name" value="${ev.name}" maxlength="200"></div>
      <div class="field"><label for="ef-city">City</label><input class="input" id="ef-city" value="${ev.city || ''}"></div>
      <div class="field"><label for="ef-date">Event date</label><input class="input" id="ef-date" type="date" value="${ev.event_date || ''}"></div>
      <div class="field"><label for="ef-by">Money needed by</label><input class="input" id="ef-by" type="date" value="${ev.money_needed_by || ''}"></div>
      <div class="field"><label for="ef-amt">Raising (Rs)</label><input class="input" id="ef-amt" type="number" min="0" value="${ev.target_amount || ''}"></div>
      <div class="field"><label for="ef-size">Audience size</label><input class="input" id="ef-size" type="number" min="1" value="${(ev.audience && ev.audience.size) || ''}"></div>
      <div class="field"><label for="ef-ask">Ask</label><select class="select" id="ef-ask"><option value="">Not set</option>${['cash', 'in_kind', 'both'].map((a) => html`<option value="${a}" ${ev.ask_type === a ? 'selected' : ''}>${cap(a)}</option>`)}</select></div>
      <div class="field full"><label for="ef-offer">Offer to sponsors (comma separated)</label><input class="input" id="ef-offer" value="${(ev.offer || []).join(', ')}"></div>
      <div class="field full"><label for="ef-con">Constraints (comma separated)</label><input class="input" id="ef-con" value="${(ev.constraints || []).join(', ')}"></div>
      <div class="field full"><label for="ef-cred">Credibility (past editions, footfall, college)</label><input class="input" id="ef-cred" value="${(ev.credibility || []).join(', ')}"></div></form>`,
      footer: html`<button type="button" class="btn" data-x>Cancel</button><button type="button" class="btn btn-primary" id="ef-save">Save</button>` });
    const g = (i) => m.el.querySelector(i).value.trim(); const list = (i) => g(i).split(',').map((s) => s.trim()).filter(Boolean);
    m.el.querySelector('#ef-save').addEventListener('click', (e) => busy(e.currentTarget, async () => {
      const body = { name: g('#ef-name'), city: g('#ef-city'), offer: list('#ef-offer'), constraints: list('#ef-con'), credibility: list('#ef-cred') };
      if (g('#ef-date')) body.event_date = g('#ef-date'); if (g('#ef-by')) body.money_needed_by = g('#ef-by'); if (g('#ef-amt')) body.target_amount = Number(g('#ef-amt')); if (g('#ef-ask')) body.ask_type = g('#ef-ask');
      if (g('#ef-size')) body.audience = { size: Number(g('#ef-size')) };
      st = await api.patch('/events/' + id, body); m.close(); draw(); toast('Profile updated');
    }));
  });
}
