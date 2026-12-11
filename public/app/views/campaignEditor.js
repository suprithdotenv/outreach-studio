import { api, qs } from '../api.js';
import { html, setHTML, ic, on, $, badge, empty, errorState, openModal, confirmDialog, busy, run, toast, ago, fmtDate, cap, debounce, avatar } from '../ui.js';
import { refresh } from '../store.js';
import { campaignForm } from './campaigns.js';
import { STAGES, STATUSES } from './leadDrawer.js';
import { go } from '../router.js';

export async function mount(root, params) {
  const id = params.id;
  let c, steps, enr, msgs, tab = 'sequence', dirty = false, destroyed = false;
  const load = async () => {
    [c, steps, enr, msgs] = await Promise.all([api.get('/campaigns/' + id), api.get(`/campaigns/${id}/steps`), api.get('/enrollments?campaign=' + id), api.get(`/campaigns/${id}/message-stats`)]);
    steps = steps.map((s) => ({ delay_days: s.delay_days, subject_hint: s.subject_hint || '', body_hint: s.body_hint || '' }));
    dirty = false;
  };
  try { await load(); } catch (e) { setHTML(root, errorState(e.status === 404 ? 'This campaign no longer exists.' : e.message, 'back')); on(root, 'click', '[data-act="back"]', () => go('campaigns')); return {}; }

  // msgs = [{step_no, approval_status, count}] aggregated on the server (no full message download).
  const sum = (rows) => rows.reduce((t, r) => t + r.count, 0);
  const stepStats = (n) => { const m = msgs.filter((x) => x.step_no === n); const by = (s) => sum(m.filter((x) => x.approval_status === s)); return { total: sum(m), pending: by('pending'), approved: by('approved'), sent: by('sent') }; };

  function seqPanel() {
    return html`<div class="card card-pad"><div class="row between mb-4"><div><h2>Sequence</h2><p class="muted">Up to 5 emails. Step 1 sends right after approval; later steps wait the delay you set. A reply, unsubscribe or do-not-contact stops the sequence.</p></div>
      <div class="row-wrap"><button type="button" class="btn btn-sm" data-act="add-step" ${steps.length >= 5 ? 'disabled' : ''}>${ic('plus', 'icon-sm')} Add step</button><button type="button" class="btn btn-sm btn-primary" data-act="save-steps" ${dirty ? '' : 'disabled'}>Save sequence</button></div></div>
      ${c.send_window_start != null && c.send_window_end != null ? html`<div class="banner warn mb-4">${ic('alert')}<div>This campaign has a send window (${c.send_window_start}:00 - ${c.send_window_end}:00 in your time zone), but scheduled sends run only once a day (09:00 UTC). A step is sent only if that daily run falls inside the window; otherwise it waits for the next day. Use "Send now" in the review queue for time-sensitive sends.</div></div>` : ''}
      <div class="seq-steps">${steps.map((s, i) => { const k = stepStats(i + 1); return html`<div class="seq-step"><div class="rail"><span class="n">${i + 1}</span></div><div class="body"><div class="card card-pad" data-step="${i}">
        <div class="row between mb-3"><div class="row gap-3"><b>Email ${i + 1}</b>${i === 0 ? html`<span class="delay-pill">${ic('clock', 'icon-sm')} Sends first</span>` : html`<label class="delay-pill" for="d-${i}">${ic('clock', 'icon-sm')} Wait <input class="input input-sm" id="d-${i}" type="number" min="0" max="90" value="${s.delay_days}" data-f="delay_days"> days after previous</label>`}</div>
          <div class="row"><button type="button" class="btn btn-ghost btn-icon btn-sm" data-move="-1" aria-label="Move step ${i + 1} up" ${i === 0 ? 'disabled' : ''}>${ic('chevron-up', 'icon-sm')}</button><button type="button" class="btn btn-ghost btn-icon btn-sm" data-move="1" aria-label="Move step ${i + 1} down" ${i === steps.length - 1 ? 'disabled' : ''}>${ic('chevron-down', 'icon-sm')}</button><button type="button" class="btn btn-ghost btn-icon btn-sm" data-act="rm-step" aria-label="Remove step ${i + 1}" ${steps.length === 1 ? 'disabled' : ''}>${ic('trash', 'icon-sm')}</button></div></div>
        <div class="form-grid"><div class="field full"><label for="sh-${i}">Subject direction (optional)</label><input class="input" id="sh-${i}" data-f="subject_hint" maxlength="300" value="${s.subject_hint}" placeholder="e.g. Short question about their onboarding"></div>
          <div class="field full"><label for="bh-${i}">What should this email do? (optional)</label><textarea class="textarea" id="bh-${i}" data-f="body_hint" maxlength="1000" placeholder="e.g. Gentle bump, add one new piece of value">${s.body_hint}</textarea></div></div>
        <div class="row-wrap mt-3">${k.total ? html`<span class="badge">${k.total} draft${k.total === 1 ? '' : 's'}</span>${k.pending ? html`<span class="badge b-warn">${k.pending} pending</span>` : ''}${k.approved ? html`<span class="badge b-ok">${k.approved} approved</span>` : ''}${k.sent ? html`<span class="badge b-primary">${k.sent} sent</span>` : ''}` : html`<span class="faint">No drafts yet for this step</span>`}</div></div></div></div>`; })}</div></div>`;
  }
  function leadsPanel() {
    const n = steps.length;
    return html`<div class="card">${enr.length ? html`<div class="table-wrap"><table class="tbl cardify"><caption class="sr-only">Enrolled leads</caption><thead><tr><th scope="col">Lead</th><th scope="col">Status</th><th scope="col">Progress</th><th scope="col">Next send</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead>
      <tbody>${enr.map((e) => html`<tr><td><div class="cell-main">${avatar(e.lead ? e.lead.name : '?')}<div><b>${e.lead ? e.lead.name : 'Unknown lead'}</b><small>${e.lead ? e.lead.email || 'no email' : ''}</small></div></div></td>
        <td data-label="Status">${badge(e.status)}</td>
        <td data-label="Progress"><span class="dots" role="img" aria-label="Step ${Math.min(e.current_step, n)} of ${n}">${Array.from({ length: n }, (_, i) => html`<i class="${e.status === 'completed' || i < e.current_step - 1 ? 'done' : i === e.current_step - 1 && e.status === 'active' ? 'cur' : ''}"></i>`)}</span> <small class="muted">${e.status === 'completed' ? 'Done' : `Step ${Math.min(e.current_step, n)}/${n}`}</small></td>
        <td class="muted" data-label="Next send">${e.status === 'active' && e.next_send_at ? ago(e.next_send_at) : '-'}</td>
        <td>${['active', 'paused'].includes(e.status) ? html`<button type="button" class="btn btn-sm" data-stop="${e.id}">Stop</button>` : ''}</td></tr>`)}</tbody></table></div>`
      : empty({ icon: 'users', title: 'No leads enrolled', text: 'Enrol leads to generate their personalized sequence. Leads without an email, or who replied, opted out or are on the suppression list, are skipped automatically.', actions: [{ label: 'Enrol leads', act: 'enroll', primary: true }] })}</div>`;
  }
  function draw() {
    const act = enr.filter((e) => e.status === 'active').length;
    setHTML(root, html`<nav aria-label="Breadcrumb" class="mb-3"><a class="crumb" href="#/campaigns">${ic('chevron-left', 'icon-sm')} Campaigns</a></nav>
      <div class="page-head"><div><div class="row gap-3"><h1>${c.name}</h1>${badge(c.status || 'draft')}</div><p>${c.icp_description || c.offer || 'Add an audience description so drafts stay on target.'}</p></div>
        <div class="actions"><button type="button" class="btn" data-act="edit">${ic('edit', 'icon-sm')} Edit audience</button><button type="button" class="btn" data-act="enroll">${ic('users', 'icon-sm')} Enrol leads</button><button type="button" class="btn" data-act="generate" ${act ? '' : 'disabled'} data-tip="${act ? 'Write drafts for every enrolled lead' : 'Enrol leads first'}">${ic('sparkles', 'icon-sm')} Generate drafts</button>
          ${c.status === 'active' ? html`<button type="button" class="btn" data-act="pause">${ic('pause', 'icon-sm')} Pause</button>` : html`<button type="button" class="btn btn-primary" data-act="launch">${ic('play', 'icon-sm')} ${c.status === 'paused' ? 'Resume' : 'Launch'}</button>`}</div></div>
      <div class="row-wrap mb-4"><div class="tabs" role="tablist" aria-label="Campaign sections">${[['sequence', 'Sequence'], ['leads', `Enrolled leads (${enr.length})`], ['audience', 'Audience']].map(([k, l]) => html`<button type="button" class="tab" role="tab" data-tab="${k}" aria-selected="${String(k === tab)}">${l}</button>`)}</div>
        <a class="btn btn-ghost btn-sm" href="#/queue">${ic('shield', 'icon-sm')} Review queue (${sum(msgs.filter((m) => m.approval_status === 'pending'))} pending here)</a></div>
      <div id="panel" role="tabpanel">${tab === 'sequence' ? seqPanel() : tab === 'leads' ? leadsPanel() : html`<div class="card card-pad"><dl class="kv"><dt>Industry</dt><dd>${c.industry || '-'}</dd><dt>Company type</dt><dd>${c.company_type || '-'}</dd><dt>Job title</dt><dd>${c.job_title || '-'}</dd><dt>Location</dt><dd>${c.location || '-'}</dd><dt>Audience</dt><dd class="pre">${c.icp_description || '-'}</dd><dt>Offer</dt><dd class="pre">${c.offer || '-'}</dd><dt>Send window</dt><dd>${c.send_window_start == null ? 'Any time' : `${c.send_window_start}:00 - ${c.send_window_end}:00`}</dd></dl><hr class="divider"><button type="button" class="btn btn-danger" data-act="delete">${ic('trash', 'icon-sm')} Delete campaign</button></div>`}</div>`);
  }
  draw();
  const redraw = async (reload = true) => { if (reload) await load(); if (!destroyed) draw(); };

  on(root, 'click', '[data-tab]', (e, b) => { tab = b.dataset.tab; draw(); $(`[data-tab="${tab}"]`, root).focus(); });
  // sequence editing (local state until saved)
  root.addEventListener('input', (e) => {
    const f = e.target.dataset && e.target.dataset.f; if (!f) return;
    const i = +e.target.closest('[data-step]').dataset.step;
    steps[i][f] = f === 'delay_days' ? Math.max(0, Math.min(90, parseInt(e.target.value, 10) || 0)) : e.target.value;
    if (!dirty) { dirty = true; const b = $('[data-act="save-steps"]', root); if (b) b.disabled = false; }
  });
  const stepIdx = (b) => +b.closest('[data-step]').dataset.step;
  on(root, 'click', '[data-act="add-step"]', () => { if (steps.length < 5) { steps.push({ delay_days: 3, subject_hint: '', body_hint: '' }); dirty = true; draw(); $$s().pop().querySelector('input,textarea').focus(); } });
  const $$s = () => [...root.querySelectorAll('[data-step]')];
  on(root, 'click', '[data-act="rm-step"]', (e, b) => { steps.splice(stepIdx(b), 1); if (steps[0]) steps[0].delay_days = 0; dirty = true; draw(); });
  on(root, 'click', '[data-move]', (e, b) => { const i = stepIdx(b), j = i + +b.dataset.move; if (j < 0 || j >= steps.length) return; [steps[i], steps[j]] = [steps[j], steps[i]]; steps[0].delay_days = 0; dirty = true; draw(); $$s()[j].querySelector(`[data-move="${b.dataset.move}"]`).focus(); });
  const saveSteps = () => api.put(`/campaigns/${id}/steps`, { steps: steps.map((s, i) => ({ delay_days: i === 0 ? 0 : s.delay_days, subject_hint: s.subject_hint.trim() || undefined, body_hint: s.body_hint.trim() || undefined })) });
  on(root, 'click', '[data-act="save-steps"]', (e, b) => busy(b, async () => { await saveSteps(); toast('Sequence saved'); await redraw(); }));

  on(root, 'click', '[data-act="edit"]', () => campaignForm(c, () => redraw()));
  on(root, 'click', '[data-act="delete"]', async () => { if (await confirmDialog('Delete this campaign?', 'Enrolments and drafts for this campaign are removed. Sent history on leads is kept.', { confirmText: 'Delete', danger: true })) { await run(() => api.del('/campaigns/' + id), 'Campaign deleted'); refresh(); go('campaigns'); } });
  on(root, 'click', '[data-act="launch"]', (e, b) => busy(b, async () => {
    if (dirty) await saveSteps();
    await api.post(`/campaigns/${id}/launch`); toast(c.status === 'paused' ? 'Campaign resumed' : 'Campaign launched. Approved steps send on schedule.'); await redraw();
  }));
  on(root, 'click', '[data-act="pause"]', (e, b) => busy(b, async () => { await api.post(`/campaigns/${id}/pause`); toast('Campaign paused'); await redraw(); }));
  on(root, 'click', '[data-stop]', async (e, b) => { if (await confirmDialog('Stop this sequence?', 'No further steps will be sent to this lead.', { confirmText: 'Stop sequence', danger: true })) { await run(() => api.post(`/enrollments/${b.dataset.stop}/stop`), 'Sequence stopped'); await redraw(); } });
  on(root, 'click', '[data-act="generate"]', (e, b) => busy(b, async () => {
    if (dirty) await saveSteps();
    let created = 0, failed = 0, rounds = 0, r;
    do { r = await api.post(`/campaigns/${id}/generate`); created += r.created; failed += r.failed_safety; rounds++; if (r.created) toast(`Drafting... ${created} so far`, 'info'); } while (r.remaining > 0 && r.created > 0 && rounds < 20);
    toast(created ? `${created} draft${created === 1 ? '' : 's'} created${failed ? `, ${failed} failed safety and need edits` : ''}. Review them in the queue.` : 'Nothing new to draft: every enrolled lead already has drafts.', created ? 'ok' : 'info');
    await redraw(); refresh();
  }));
  on(root, 'click', '[data-act="enroll"]', () => enrollModal());

  function enrollModal() {
    const picked = new Set(); let mode = 'pick', q = '', rows = [];
    const m = openModal({ title: 'Enrol leads', size: 'lg', body: html`<div class="tabs mb-3" role="group" aria-label="How to choose"><button type="button" class="tab" data-m="pick" aria-selected="true">Pick leads</button><button type="button" class="tab" data-m="filter" aria-selected="false">By filter</button></div><div id="en-body"></div>`,
      footer: html`<button type="button" class="btn" data-x>Cancel</button><button type="button" class="btn btn-primary" id="en-go">Enrol</button>` });
    const body = m.el.querySelector('#en-body'), go_ = m.el.querySelector('#en-go');
    const label = () => { go_.textContent = mode === 'pick' ? `Enrol ${picked.size} lead${picked.size === 1 ? '' : 's'}` : 'Enrol matching leads'; go_.disabled = mode === 'pick' && !picked.size; };
    async function loadRows() { try { rows = await api.get('/leads' + qs({ q, page: 1, page_size: 60, sort: 'name' })); } catch (e) { rows = []; } drawPick(); }
    function drawPick() {
      setHTML(body, html`<div class="input-wrap mb-3">${ic('search', 'icon-sm')}<input class="input" id="en-q" type="search" placeholder="Search leads" aria-label="Search leads to enrol" value="${q}"></div>
        <div class="picker-list" role="group" aria-label="Leads">${rows.length ? rows.map((l) => html`<label><input type="checkbox" data-lead="${l.id}" ${picked.has(l.id) ? 'checked' : ''}>${avatar(l.name, 'sm')}<span class="grow truncate"><b>${l.name}</b> <span class="muted">${l.company || ''}</span></span><span class="faint">${l.email || 'no email'}</span></label>`) : html`<p class="muted" data-pad>No leads found.</p>`}</div>`);
      label();
    }
    function drawFilter() {
      setHTML(body, html`<p class="muted mb-3">Enrol every lead that matches. Up to 500 at a time.</p><div class="form-grid"><div class="field"><label for="ef-s">Status</label><select class="select" id="ef-s"><option value="">Any</option>${STATUSES.map((s) => html`<option value="${s}">${cap(s)}</option>`)}</select></div><div class="field"><label for="ef-t">Pipeline stage</label><select class="select" id="ef-t"><option value="">Any</option>${STAGES.map((s) => html`<option value="${s}">${cap(s)}</option>`)}</select></div><div class="field"><label for="ef-m">Minimum score</label><input class="input" id="ef-m" type="number" min="0" max="100" placeholder="0"></div></div>`);
      label();
    }
    m.el.addEventListener('click', (e) => { const t = e.target.closest('[data-m]'); if (!t) return; mode = t.dataset.m; m.el.querySelectorAll('[data-m]').forEach((x) => x.setAttribute('aria-selected', String(x === t))); mode === 'pick' ? loadRows() : drawFilter(); });
    m.el.addEventListener('change', (e) => { if (e.target.dataset.lead) { e.target.checked ? picked.add(e.target.dataset.lead) : picked.delete(e.target.dataset.lead); label(); } });
    m.el.addEventListener('input', debounce((e) => { if (e.target.id === 'en-q') { q = e.target.value.trim(); loadRows(); } }, 300));
    go_.addEventListener('click', () => busy(go_, async () => {
      let payload;
      if (mode === 'pick') payload = { leadIds: [...picked] };
      else { const f = {}; const s = m.el.querySelector('#ef-s').value, t = m.el.querySelector('#ef-t').value, sc = m.el.querySelector('#ef-m').value; if (s) f.status = s; if (t) f.stage = t; if (sc) f.min_score = Number(sc); payload = { filter: f }; }
      const r = await api.post(`/campaigns/${id}/enroll`, payload);
      const why = r.skipped.length ? ` (${r.skipped.length} skipped: ${[...new Set(r.skipped.map((s) => cap(s.reason)))].join(', ')})` : '';
      toast(`${r.enrolled} lead${r.enrolled === 1 ? '' : 's'} enrolled${why}`, r.enrolled ? 'ok' : 'info');
      m.close(); await redraw(); tab = 'leads'; draw(); refresh();
    }));
    loadRows();
  }
  window.addEventListener('beforeunload', beforeUnload);
  function beforeUnload(e) { if (dirty) { e.preventDefault(); e.returnValue = ''; } }
  return { destroy() { destroyed = true; window.removeEventListener('beforeunload', beforeUnload); } };
}
