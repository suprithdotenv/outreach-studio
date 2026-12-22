// Shared lead UI: add/edit form (modal) and detail drawer with timeline.
import { api } from '../api.js';
import { html, ic, on, openModal, openDrawer, confirmDialog, avatar, badge, busy, toast, run, ago, fmtDate, cap, setHTML, emit, safetyBadge } from '../ui.js';
import { refresh } from '../store.js';

export const STAGES = ['new', 'contacted', 'replied', 'meeting', 'won', 'lost'];
export const STATUSES = ['new', 'qualified', 'unqualified', 'contacted', 'replied', 'do_not_contact'];
export const FIELDS = [['name', 'Full name', true], ['email', 'Email'], ['company', 'Company'], ['job_title', 'Job title'], ['industry', 'Industry'], ['location', 'Location'], ['linkedin_url', 'LinkedIn URL']];
export const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : '');

export function openLeadForm(lead, onSaved) {
  const edit = !!(lead && lead.id);
  lead = lead || {};
  const m = openModal({
    title: edit ? 'Edit lead' : 'Add a lead',
    body: html`<form id="lead-form" class="form-grid" novalidate>
      ${FIELDS.map(([k, label, req]) => html`<div class="field ${k === 'name' || k === 'linkedin_url' ? 'full' : ''}"><label for="lf-${k}">${label}${req ? ' *' : ''}</label>
        <input class="input" id="lf-${k}" name="${k}" ${k === 'email' ? html`type="email" autocomplete="off"` : html`type="${k === 'linkedin_url' ? 'url' : 'text'}"`} value="${lead[k] || ''}" ${req ? 'required' : ''} ${k === 'linkedin_url' ? html`placeholder="https://www.linkedin.com/in/..."` : ''}><div class="field-err" data-err="${k}" aria-live="polite"></div></div>`)}
      ${edit ? '' : html`<div class="field full"><label class="row-wrap" for="lf-draft"><input type="checkbox" id="lf-draft" checked> Also write a LinkedIn draft for the Review Queue</label></div>
      <div class="field full" id="lf-ctx-wrap"><label for="lf-ctx">What is the message about? (optional)</label><textarea class="input" id="lf-ctx" rows="2" maxlength="500" placeholder="e.g. Thank him for an amazing session and say I'd like to stay connected"></textarea><small class="muted">The draft uses only this and the lead details above, and stays within LinkedIn's 200-character note limit. Without an AI provider it is a labeled generic template.</small></div>`}
      <div class="full form-error hide" role="alert" id="lf-err"></div></form>`,
    footer: html`<button type="button" class="btn" data-x>Cancel</button><button type="submit" form="lead-form" class="btn btn-primary" id="lf-save">${edit ? 'Save changes' : 'Add lead'}</button>`,
  });
  const form = m.el.querySelector('#lead-form');
  if (!edit) {
    const draftBox = m.el.querySelector('#lf-draft'); const ctxWrap = m.el.querySelector('#lf-ctx-wrap');
    draftBox.addEventListener('change', () => { ctxWrap.hidden = !draftBox.checked; });
  }
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    m.el.querySelectorAll('[data-err]').forEach((x) => { x.textContent = ''; });
    const body = {};
    for (const [k] of FIELDS) { const v = form.elements[k].value.trim(); if (edit) body[k] = v || null; else if (v) body[k] = v; }
    if (!body.name) { m.el.querySelector('[data-err="name"]').textContent = 'Name is required.'; form.elements.name.focus(); return; }
    const errBox = m.el.querySelector('#lf-err'); errBox.classList.add('hide');
    try {
      await busy(m.el.querySelector('#lf-save'), async () => {
        const row = edit ? await api.put('/leads/' + lead.id, body) : await api.post('/leads', body);
        toast(edit ? 'Lead updated' : 'Lead added');
        if (!edit && m.el.querySelector('#lf-draft').checked) {
          try { await api.post('/messages/generate', { lead_id: row.id, channel: 'linkedin', context: m.el.querySelector('#lf-ctx').value.trim() || undefined }); toast('LinkedIn draft is in the Review Queue', 'ok'); }
          catch (x) { toast('Lead added, but the draft failed: ' + x.message, 'err'); }
        }
        m.close(); refresh(); if (onSaved) onSaved(row);
      }, null);
    } catch (x) { /* busy->run already toasts */ }
  });
  return m;
}

function tlItem(t) {
  const ev = t.event || '';
  let label = cap(ev), ico = 'clock', kind = '';
  if (t.type === 'message') { label = `${t.channel === 'linkedin' ? 'LinkedIn' : 'Email'} draft${t.step_no ? ' (step ' + t.step_no + ')' : ''}`; ico = 'edit'; kind = 'pri'; }
  else if (ev === 'email_sent') { label = 'Email sent'; ico = 'send'; kind = 'ok'; }
  else if (ev === 'message_sent' || ev === 'linkedin_sent') { label = 'Marked sent'; ico = 'check'; kind = 'ok'; }
  else if (ev === 'reply_received' || ev === 'status_replied') { label = 'Reply received'; ico = 'reply'; kind = 'ok'; }
  else if (ev === 'unsubscribed') { label = 'Unsubscribed'; ico = 'ban'; kind = 'warn'; }
  else if (/bounce|complaint|do_not_contact/.test(ev)) { ico = 'ban'; kind = 'warn'; }
  return html`<li><span class="tdot ${kind}">${ic(ico)}</span><div class="tbody"><b>${label}</b> <small>${ago(t.at)} - ${fmtDate(t.at)}</small>
    ${t.type === 'message' ? html`<div class="row-wrap mt-2">${badge(t.approval_status)} ${t.validation_result ? safetyBadge(t.validation_result) : ''}${t.send_status && t.send_status !== 'none' ? badge(t.send_status) : ''}</div>` : ''}
    ${t.content ? html`<div class="quote pre">${t.content}</div>` : ''}</div></li>`;
}

export async function openLeadDrawer(id, { onChange, onClose } = {}) {
  const d = openDrawer({ title: 'Lead details', body: html`<div class="drawer-body"><span class="skel skel-line"></span><span class="skel skel-block"></span></div>`, onClose });
  let lead;
  const draw = async () => {
    const [l, tl] = await Promise.all([api.get('/leads/' + id), api.get('/leads/' + id + '/timeline').catch(() => [])]);
    lead = l;
    const link = safeUrl(l.linkedin_url);
    d.setBody(html`<div class="drawer-head">${avatar(l.name, 'lg')}<div class="grow"><h2 class="truncate">${l.name}</h2><p class="muted truncate">${[l.job_title, l.company].filter(Boolean).join(' at ') || 'No role or company yet'}</p>
        <div class="row-wrap mt-2">${badge(l.status)} <span class="badge b-primary stage-badge">${cap(l.pipeline_stage || 'new')}</span>${(l.tags || []).map((t) => html`<span class="chip">${ic('tag', 'icon-sm')}${t}</span>`)}</div></div>
        <button type="button" class="btn btn-ghost btn-icon" data-x aria-label="Close details">${ic('x')}</button></div>
      <div class="drawer-body" id="ld-body">
        <div class="row-wrap">
          <button type="button" class="btn btn-sm btn-primary" data-act="draft" data-ch="email">${ic('mail', 'icon-sm')} Draft email</button>
          <button type="button" class="btn btn-sm" data-act="draft" data-ch="linkedin">${ic('link', 'icon-sm')} LinkedIn draft</button>
          <button type="button" class="btn btn-sm" data-act="score">${ic('target', 'icon-sm')} Score</button>
          <button type="button" class="btn btn-sm" data-act="reply">${ic('reply', 'icon-sm')} Log reply</button>
          <button type="button" class="btn btn-sm" data-act="edit">${ic('edit', 'icon-sm')} Edit</button>
          <button type="button" class="btn btn-sm btn-danger" data-act="delete" aria-label="Delete lead">${ic('trash', 'icon-sm')}</button></div>
        <dl class="kv mt-4">
          <dt>Email</dt><dd>${l.email || html`<span class="faint">None</span>`}</dd>
          <dt>Score</dt><dd><div class="score"><div class="progress"><i data-css="--w:${l.lead_score || 0}%"></i></div><b class="num">${l.lead_score || 0}</b></div></dd>
          <dt>Industry</dt><dd>${l.industry || '-'}</dd><dt>Location</dt><dd>${l.location || '-'}</dd>
          <dt>LinkedIn</dt><dd>${link ? html`<a href="${link}" target="_blank" rel="noopener noreferrer">View profile ${ic('external', 'icon-sm')}</a>` : html`<span class="faint">-</span>`}</dd>
          <dt>Source</dt><dd>${cap(l.source || 'manual')}</dd><dt>Added</dt><dd>${fmtDate(l.created_at)}</dd>
          ${l.unsubscribed_at ? html`<dt>Unsubscribed</dt><dd>${fmtDate(l.unsubscribed_at)}</dd>` : ''}</dl>
        <div class="form-grid mt-4"><div class="field"><label for="ld-stage">Pipeline stage</label><select class="select" id="ld-stage">${STAGES.map((s) => html`<option value="${s}" ${s === l.pipeline_stage ? 'selected' : ''}>${cap(s)}</option>`)}</select></div>
          <div class="field"><label for="ld-status">Status</label><select class="select" id="ld-status" ${l.unsubscribed_at ? 'disabled' : ''}>${STATUSES.map((s) => html`<option value="${s}" ${s === l.status ? 'selected' : ''}>${cap(s)}</option>`)}</select></div>
          <div class="field full"><label for="ld-notes">Notes</label><textarea class="textarea" id="ld-notes" maxlength="2000" placeholder="Context for personalization (only facts you know)">${l.notes || ''}</textarea></div>
          <div class="field full"><label for="ld-tags">Tags</label><input class="input" id="ld-tags" value="${(l.tags || []).join(', ')}" placeholder="comma, separated"><span class="hint">Up to 20 tags.</span></div></div>
        <div class="row mt-3"><button type="button" class="btn btn-sm btn-primary" data-act="save-notes">Save notes and tags</button></div>
        <hr class="divider"><h3 class="mb-3">Timeline</h3>
        ${tl.length ? html`<ol class="timeline">${tl.map((t, i) => html`${tlItem(t)}`)}</ol>` : html`<p class="muted">Nothing has happened with this lead yet. Draft a message to get started.</p>`}
      </div>`);
  };
  try { await draw(); } catch (e) { d.setBody(html`<div class="drawer-head"><h2>Lead not found</h2><button type="button" class="btn btn-ghost btn-icon right" data-x aria-label="Close">${ic('x')}</button></div><div class="drawer-body"><p class="muted">${e.message}</p></div>`); return d; }
  const changed = () => { refresh(); if (onChange) onChange(); };
  on(d.el, 'click', '[data-act]', async (e, b) => {
    const a = b.dataset.act;
    if (a === 'draft') await busy(b, async () => { const m = await api.post('/messages/generate', { lead_id: id, channel: b.dataset.ch }); toast(`Draft created (${m.provider === 'anthropic' ? 'AI' : 'template'}, safety ${m.validation_result}). Review it in the queue.`); await draw(); changed(); });
    else if (a === 'score') await busy(b, async () => {
      const r = await api.post('/leads/' + id + '/score'); toast(`Score ${r.score}`); await draw(); changed();
    });
    else if (a === 'edit') openLeadForm(lead, async () => { await draw(); changed(); });
    else if (a === 'delete') { if (await confirmDialog('Delete this lead?', 'This also removes their messages, history and sequence enrolments.', { confirmText: 'Delete', danger: true })) { const r = await run(() => api.del('/leads/' + id), 'Lead deleted'); if (r !== undefined) { d.close(); changed(); } } }
    else if (a === 'reply') openReplyModal(lead, async () => { await draw(); changed(); });
    else if (a === 'save-notes') await busy(b, async () => {
      const tags = d.el.querySelector('#ld-tags').value.split(',').map((x) => x.trim()).filter(Boolean);
      await api.put('/leads/' + id, { notes: d.el.querySelector('#ld-notes').value.trim() || null, tags }); toast('Saved'); await draw(); changed();
    });
  });
  d.el.addEventListener('change', async (e) => {
    if (e.target.id === 'ld-stage') await run(async () => { await api.patch('/leads/' + id + '/stage', { stage: e.target.value }); toast('Stage updated'); await draw(); changed(); });
    if (e.target.id === 'ld-status' && lead && lead.status === 'do_not_contact' && e.target.value !== 'do_not_contact'
      && !(await confirmDialog('Lift do not contact?', 'This lead was marked do not contact, so they are on your suppression list. Changing the status removes that suppression and allows outreach again. Only do this if the person asked to be contacted.', { confirmText: 'Allow contact', danger: true }))) { await draw(); return; }
    if (e.target.id === 'ld-status') await run(async () => { await api.put('/leads/' + id, { status: e.target.value }); toast('Status updated'); await draw(); changed(); });
  });
  return d;
}

export function openReplyModal(lead, onDone) {
  const m = openModal({ title: `Log a reply from ${lead.name}`, size: 'sm',
    body: html`<p class="muted mb-3">This marks the lead as replied and stops any running sequences for them.</p><div class="field"><label for="rp-text">What did they say? (optional)</label><textarea class="textarea" id="rp-text" maxlength="2000"></textarea></div>`,
    footer: html`<button type="button" class="btn" data-x>Cancel</button><button type="button" class="btn btn-primary" id="rp-save">Log reply</button>` });
  m.el.querySelector('#rp-save').addEventListener('click', (e) => busy(e.currentTarget, async () => {
    await api.post('/leads/' + lead.id + '/replied', { content: m.el.querySelector('#rp-text').value.trim() || undefined });
    toast('Reply logged, sequences stopped'); m.close(); refresh(); if (onDone) onDone();
  }));
}
