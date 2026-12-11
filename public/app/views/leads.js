import { api, apiFull, qs } from '../api.js';
import { html, setHTML, ic, on, $, badge, avatar, empty, errorState, skelTable, debounce, busy, run, toast, confirmDialog, openModal, cap, ago, openMenu } from '../ui.js';
import { store, refresh } from '../store.js';
import { STAGES, STATUSES, openLeadForm, openLeadDrawer } from './leadDrawer.js';
import { openImportWizard } from './importWizard.js';
import { go } from '../router.js';

const st = { q: '', status: '', stage: '', sort: '-created_at', page: 1, size: 25 };

export async function mount(root, params) {
  const sel = new Set();
  let rows = [], total = 0, campaigns = [], drawer = null, destroyed = false;
  campaigns = await api.get('/campaigns').catch(() => []);

  setHTML(root, html`
    <div class="page-head"><div><h1>Leads</h1><p>Everyone you might reach out to. Search, filter, import a CSV, or open a lead for its full history.</p></div>
      <div class="actions"><button type="button" class="btn" data-act="import">${ic('upload', 'icon-sm')} Import CSV</button><button type="button" class="btn btn-primary" data-act="new">${ic('plus', 'icon-sm')} Add lead</button></div></div>
    <div class="toolbar"><div class="input-wrap">${ic('search', 'icon-sm')}<input class="input" id="lead-q" type="search" placeholder="Search name, company or email" aria-label="Search leads" value="${st.q}"></div>
      <select class="select" id="f-status" aria-label="Filter by status"><option value="">All statuses</option>${STATUSES.map((s) => html`<option value="${s}" ${s === st.status ? 'selected' : ''}>${cap(s)}</option>`)}</select>
      <select class="select" id="f-stage" aria-label="Filter by pipeline stage"><option value="">All stages</option>${STAGES.map((s) => html`<option value="${s}" ${s === st.stage ? 'selected' : ''}>${cap(s)}</option>`)}</select>
      <button type="button" class="btn btn-ghost btn-sm right" data-act="score-all" data-tip="Score every lead that has a campaign">${ic('target', 'icon-sm')} Score all</button></div>
    <div id="results" aria-live="polite"></div><div id="bulk"></div>`);

  const results = $('#results', root);

  async function load() {
    try {
      const { data, headers } = await apiFull('GET', '/leads' + qs({ q: st.q, status: st.status, stage: st.stage, sort: st.sort, page: st.page, page_size: st.size }));
      rows = data; total = Number(headers.get('X-Total-Count')) || rows.length;
      if (!rows.length && st.page > 1) { st.page = 1; return load(); }
      draw();
    } catch (e) { setHTML(results, errorState(e.message)); }
  }
  const sortBtn = (key, label) => {
    const on_ = st.sort.replace('-', '') === key, desc = st.sort.startsWith('-');
    return html`<th scope="col" aria-sort="${on_ ? (desc ? 'descending' : 'ascending') : 'none'}"><button type="button" data-sort="${key}">${label}${on_ ? ic(desc ? 'arrow-down' : 'arrow-up', 'icon-sm') : ''}</button></th>`;
  };
  function drawBulk() {
    const n = sel.size;
    setHTML($('#bulk', root), n ? html`<div class="bulkbar" role="region" aria-label="Bulk actions"><b>${n} selected</b>
      <button type="button" class="btn btn-sm" data-bulk="score">${ic('target', 'icon-sm')} Score</button>
      <select class="select" id="bulk-status" aria-label="Set status for selected"><option value="">Set status...</option>${STATUSES.map((s) => html`<option value="${s}">${cap(s)}</option>`)}</select>
      <select class="select" id="bulk-enroll" aria-label="Enroll selected in campaign"><option value="">Enroll in campaign...</option>${campaigns.map((c) => html`<option value="${c.id}">${c.name}</option>`)}</select>
      <button type="button" class="btn btn-sm" data-bulk="tag">${ic('tag', 'icon-sm')} Tag</button>
      <button type="button" class="btn btn-sm" data-bulk="delete">${ic('trash', 'icon-sm')} Delete</button>
      <button type="button" class="btn btn-sm btn-icon" data-bulk="clear" aria-label="Clear selection">${ic('x', 'icon-sm')}</button></div>` : html``);
  }
  function draw() {
    const filtered = st.q || st.status || st.stage;
    if (!rows.length) {
      setHTML(results, filtered
        ? html`<div class="card">${empty({ icon: 'search', title: 'No leads match', text: 'Try a different search or clear the filters.', actions: [{ label: 'Clear filters', act: 'clear', primary: true }] })}</div>`
        : html`<div class="card">${empty({ icon: 'users', title: 'No leads yet', text: 'Import a CSV or add your first lead. Reachwise personalizes outreach only from the details you provide, so quality in means quality out.', actions: [{ label: 'Import CSV', act: 'import', primary: true }, { label: 'Add a lead', act: 'new' }] })}</div>`);
      drawBulk(); return;
    }
    const pages = Math.max(1, Math.ceil(total / st.size));
    const allOn = rows.every((r) => sel.has(r.id));
    setHTML(results, html`<div class="card"><div class="table-wrap"><table class="tbl cardify"><caption class="sr-only">Leads</caption>
      <thead><tr><th class="w-check" scope="col"><input type="checkbox" id="sel-all" aria-label="Select all leads on this page" ${allOn ? 'checked' : ''}></th>${sortBtn('name', 'Lead')}<th scope="col">Company</th>${sortBtn('lead_score', 'Score')}<th scope="col">Status</th><th scope="col">Stage</th>${sortBtn('created_at', 'Added')}<th scope="col"><span class="sr-only">Actions</span></th></tr></thead>
      <tbody>${rows.map((l) => html`<tr class="clickable ${sel.has(l.id) ? 'is-sel' : ''}" data-id="${l.id}">
        <td class="w-check"><input type="checkbox" data-sel="${l.id}" aria-label="Select ${l.name}" ${sel.has(l.id) ? 'checked' : ''}></td>
        <td><div class="cell-main">${avatar(l.name)}<div class="truncate"><b><a href="#/leads/${l.id}" data-open="${l.id}">${l.name}</a></b><small>${l.email || 'no email'}</small></div></div></td>
        <td data-label="Company"><div class="truncate">${l.company || '-'}</div><small class="muted">${l.job_title || ''}</small></td>
        <td data-label="Score"><div class="score"><div class="progress"><i data-css="--w:${l.lead_score || 0}%"></i></div><span class="num">${l.lead_score || 0}</span></div></td>
        <td data-label="Status">${badge(l.status)}</td><td data-label="Stage"><span class="badge b-primary">${cap(l.pipeline_stage || 'new')}</span></td>
        <td class="muted" data-label="Added">${ago(l.created_at)}</td>
        <td><button type="button" class="btn btn-ghost btn-icon btn-sm" data-row-menu="${l.id}" aria-label="Actions for ${l.name}" aria-haspopup="menu">${ic('more')}</button></td></tr>`)}</tbody></table></div>
      <div class="pager"><span>${(st.page - 1) * st.size + 1}-${(st.page - 1) * st.size + rows.length} of ${total}</span><span class="right row"><button type="button" class="btn btn-sm" data-page="${st.page - 1}" ${st.page <= 1 ? 'disabled' : ''}>${ic('chevron-left', 'icon-sm')} Prev</button><span class="num">Page ${st.page} / ${pages}</span><button type="button" class="btn btn-sm" data-page="${st.page + 1}" ${st.page >= pages ? 'disabled' : ''}>Next ${ic('chevron-right', 'icon-sm')}</button></span></div></div>`);
    drawBulk();
  }

  const open = async (id) => { if (drawer && !drawer.closed) drawer.close(); drawer = await openLeadDrawer(id, { onChange: () => load(), onClose: () => { if (!destroyed && location.hash.startsWith('#/leads/')) history.replaceState(null, '', '#/leads'); } }); };
  const newLead = () => openLeadForm(null, () => load());
  const importCsv = () => openImportWizard({ campaigns, onDone: () => load() });

  on(root, 'click', '[data-act]', async (e, b) => {
    const a = b.dataset.act;
    if (a === 'new') newLead(); else if (a === 'import') importCsv();
    else if (a === 'clear') { Object.assign(st, { q: '', status: '', stage: '', page: 1 }); $('#lead-q', root).value = ''; $('#f-status', root).value = ''; $('#f-stage', root).value = ''; load(); }
    else if (a === 'score-all') await busy(b, async () => { const r = await api.post('/leads/score-all'); toast(`Scored ${r.scored} lead${r.scored === 1 ? '' : 's'}${r.skipped ? `, skipped ${r.skipped} without a campaign` : ''}`); await load(); refresh(); });
  });
  on(root, 'click', '[data-open]', (e, a) => { e.preventDefault(); e.stopPropagation(); open(a.dataset.open); });
  on(root, 'click', 'tr.clickable', (e, tr) => { if (e.target.closest('input,button,a,select')) return; open(tr.dataset.id); });
  on(root, 'click', '[data-sort]', (e, b) => { const k = b.dataset.sort; st.sort = st.sort === k ? '-' + k : k; st.page = 1; load(); });
  on(root, 'click', '[data-page]', (e, b) => { st.page = +b.dataset.page; load().then(() => window.scrollTo({ top: 0 })); });
  on(root, 'click', '[data-row-menu]', (e, b) => {
    const id = b.dataset.rowMenu, l = rows.find((r) => r.id === id);
    openMenu(b, [
      { label: 'Open details', icon: 'eye', onClick: () => open(id) }, { label: 'Edit', icon: 'edit', onClick: () => openLeadForm(l, () => load()) },
      { label: 'View in pipeline', icon: 'kanban', onClick: () => go('pipeline') }, { sep: true },
      { label: 'Delete', icon: 'trash', danger: true, onClick: async () => { if (await confirmDialog('Delete this lead?', `${l.name} and their messages and history will be removed.`, { confirmText: 'Delete', danger: true })) { await run(() => api.del('/leads/' + id), 'Lead deleted'); sel.delete(id); load(); refresh(); } } },
    ], { align: 'right' });
  });
  root.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.id === 'sel-all') { rows.forEach((r) => (t.checked ? sel.add(r.id) : sel.delete(r.id))); draw(); $('#sel-all', root).focus(); }
    else if (t.dataset.sel) { t.checked ? sel.add(t.dataset.sel) : sel.delete(t.dataset.sel); t.closest('tr').classList.toggle('is-sel', t.checked); drawBulk(); }
    else if (t.id === 'f-status') { st.status = t.value; st.page = 1; load(); }
    else if (t.id === 'f-stage') { st.stage = t.value; st.page = 1; load(); }
    else if (t.id === 'bulk-status' && t.value) await bulk('status', { status: t.value }, `Status set to ${cap(t.value)}`);
    else if (t.id === 'bulk-enroll' && t.value) await bulk('enroll', { campaign_id: t.value }, 'Enrolled');
  });
  root.addEventListener('input', debounce((e) => { if (e.target.id === 'lead-q') { st.q = e.target.value.trim(); st.page = 1; load(); } }, 300));

  async function bulk(action, extra, okMsg) {
    const ids = [...sel];
    await run(async () => {
      const r = await api.post('/leads/bulk', { ids, action, ...extra });
      const skipped = r.skipped && r.skipped.length ? `, ${r.skipped.length} skipped (${[...new Set(r.skipped.map((s) => cap(s.reason)))].join(', ')})` : '';
      toast(`${okMsg || cap(action)}: ${r.done} done${skipped}`, r.done ? 'ok' : 'info');
      if (action === 'delete') sel.clear();
      await load(); refresh();
    });
    drawBulk();
  }
  on(root, 'click', '[data-bulk]', async (e, b) => {
    const a = b.dataset.bulk;
    if (a === 'clear') { sel.clear(); draw(); }
    else if (a === 'score') await busy(b, () => bulk('score', {}, 'Scored'));
    else if (a === 'delete') { if (await confirmDialog(`Delete ${sel.size} leads?`, 'Their messages, history and enrolments are removed too. This cannot be undone.', { confirmText: 'Delete', danger: true })) await bulk('delete', {}, 'Deleted'); }
    else if (a === 'tag') {
      const m = openModal({ title: `Tag ${sel.size} leads`, size: 'sm', body: html`<div class="field"><label for="bt">Tag</label><input class="input" id="bt" maxlength="40" placeholder="e.g. webinar-2026"></div><div class="row mt-3"><label class="row"><input type="radio" name="bm" value="add" checked> Add</label><label class="row"><input type="radio" name="bm" value="remove"> Remove</label></div>`, footer: html`<button type="button" class="btn" data-x>Cancel</button><button type="button" class="btn btn-primary" id="bt-ok">Apply</button>` });
      m.el.querySelector('#bt-ok').addEventListener('click', async () => { const tag = m.el.querySelector('#bt').value.trim(); if (!tag) return; m.close(); await bulk('tag', { tag, mode: m.el.querySelector('input[name=bm]:checked').value }, 'Tagged'); });
    }
  });

  const act = (name) => { if (name === 'new-lead') newLead(); else if (name === 'import-csv') importCsv(); };
  const onAction = (e) => act(e.detail);
  window.addEventListener('app:action', onAction);

  await load();
  if (params && params.id) open(params.id);
  if (store.pendingAction) { const p = store.pendingAction; store.pendingAction = null; act(p); }
  return { destroy() { destroyed = true; window.removeEventListener('app:action', onAction); if (drawer && !drawer.closed) drawer.close(); } };
}
