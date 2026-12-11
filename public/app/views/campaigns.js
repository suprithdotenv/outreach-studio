import { api } from '../api.js';
import { html, setHTML, ic, on, $, badge, empty, errorState, openModal, busy, toast, ago } from '../ui.js';
import { store, refresh } from '../store.js';
import { go } from '../router.js';

export function campaignForm(c, onSaved) {
  const edit = !!(c && c.id); c = c || {};
  const hours = (sel) => html`<option value="">None</option>${Array.from({ length: 25 }, (_, h) => html`<option value="${h}" ${String(sel) === String(h) ? 'selected' : ''}>${String(h).padStart(2, '0')}:00</option>`)}`;
  const T = (k, label, ph, full) => html`<div class="field ${full ? 'full' : ''}"><label for="cf-${k}">${label}</label><input class="input" id="cf-${k}" name="${k}" value="${c[k] || ''}" placeholder="${ph || ''}" maxlength="200"></div>`;
  const m = openModal({
    title: edit ? 'Edit campaign' : 'New campaign', size: 'lg',
    body: html`<form id="cf" class="form-grid" novalidate>
      ${T('name', 'Campaign name *', 'e.g. Q1 outreach to SaaS CTOs', true)}
      <div class="full"><h3 class="mt-2">Ideal customer profile</h3><p class="muted">Used to score leads and to ground every draft in who you are targeting.</p></div>
      ${T('industry', 'Industry', 'SaaS, fintech...')}${T('company_type', 'Company type', 'Series A startup...')}${T('job_title', 'Target job title', 'CTO, Head of Growth...')}${T('location', 'Location', 'United States')}
      <div class="field full"><label for="cf-icp_description">Who is this for?</label><textarea class="textarea" id="cf-icp_description" name="icp_description" maxlength="2000" placeholder="Describe the people you want to reach and why they care.">${c.icp_description || ''}</textarea></div>
      <div class="field full"><label for="cf-offer">What are you offering?</label><textarea class="textarea" id="cf-offer" name="offer" maxlength="1000" placeholder="One or two honest sentences about your product or service.">${c.offer || ''}</textarea><span class="hint">Drafts only use facts you provide here and in the lead record.</span></div>
      <div class="field"><label for="cf-send_window_start">Send window starts</label><select class="select" id="cf-send_window_start" name="send_window_start">${hours(c.send_window_start)}</select></div>
      <div class="field"><label for="cf-send_window_end">Send window ends</label><select class="select" id="cf-send_window_end" name="send_window_end">${hours(c.send_window_end)}</select><span class="hint">Your time zone from Settings. Leave both empty to send any time.</span></div>
      <div class="full field-err" id="cf-err" role="alert"></div></form>`,
    footer: html`<button type="button" class="btn" data-x>Cancel</button><button type="submit" form="cf" class="btn btn-primary" id="cf-save">${edit ? 'Save changes' : 'Create campaign'}</button>`,
  });
  const form = m.el.querySelector('#cf');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {};
    for (const el of form.elements) { if (!el.name) continue; const v = el.value.trim(); if (el.name.startsWith('send_window')) body[el.name] = v === '' ? null : Number(v); else if (edit) body[el.name] = v || null; else if (v) body[el.name] = v; }
    if (!body.name) { m.el.querySelector('#cf-err').textContent = 'Give the campaign a name.'; form.elements.name.focus(); return; }
    m.el.querySelector('#cf-err').textContent = '';
    await busy(m.el.querySelector('#cf-save'), async () => {
      const row = edit ? await api.put('/campaigns/' + c.id, body) : await api.post('/campaigns', body);
      toast(edit ? 'Campaign saved' : 'Campaign created'); m.close(); refresh(); if (onSaved) onSaved(row);
    });
  });
  return m;
}

export async function mount(root) {
  let camps, enr;
  try { [camps, enr] = await Promise.all([api.get('/campaigns'), api.get('/enrollments').catch(() => [])]); store.campaignCount = camps.length; } catch (e) { setHTML(root, errorState(e.message)); on(root, 'click', '[data-act="retry"]', () => mount(root)); return {}; }
  const counts = (id) => { const mine = enr.filter((e) => e.campaign_id === id); return { total: mine.length, active: mine.filter((e) => e.status === 'active').length, replied: mine.filter((e) => e.status === 'replied').length }; };
  const draw = () => setHTML(root, html`<div class="page-head"><div><h1>Campaigns</h1><p>A campaign pairs an audience with a multi-step email sequence. You approve each lead's messages once; later steps send on schedule if they still pass safety.</p></div>
      <div class="actions"><button type="button" class="btn btn-primary" data-act="new">${ic('plus', 'icon-sm')} New campaign</button></div></div>
    ${camps.length ? html`<div class="camp-grid">${camps.map((c, i) => { const k = counts(c.id); return html`<a class="card camp-card card-hover reveal-in" href="#/campaigns/${c.id}" data-css="--d:${i * 50}ms">
        <div class="row between"><h2 class="truncate">${c.name}</h2>${badge(c.status || 'draft')}</div>
        <p class="muted pre truncate">${c.icp_description || c.offer || 'No description yet.'}</p>
        <div class="row-wrap">${[c.industry, c.job_title, c.location].filter(Boolean).map((t) => html`<span class="chip">${t}</span>`)}</div>
        <div class="row gap-4 muted mt-2"><span><b class="num">${k.total}</b> enrolled</span><span><b class="num">${k.active}</b> active</span><span><b class="num">${k.replied}</b> replied</span><span class="right faint">${ago(c.created_at)}</span></div></a>`; })}</div>`
      : html`<div class="card">${empty({ icon: 'layers', title: 'Create your first campaign', text: 'Describe who you want to reach, write a short sequence, enrol leads, and review every draft before anything sends.', actions: [{ label: 'New campaign', act: 'new', primary: true }] })}</div>`}`);
  draw();
  const create = () => campaignForm(null, (row) => go('campaigns/' + row.id));
  on(root, 'click', '[data-act="new"]', create);
  const onAction = (e) => { if (e.detail === 'new-campaign') create(); };
  window.addEventListener('app:action', onAction);
  if (store.pendingAction === 'new-campaign') { store.pendingAction = null; create(); }
  return { destroy() { window.removeEventListener('app:action', onAction); } };
}
