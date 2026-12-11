// Kanban board. Real HTML5 drag-and-drop (mouse) persisted via PATCH /leads/:id/stage, with optimistic update and rollback.
// Keyboard / touch alternative: each card has a "Move to" menu, and Alt+Left/Right moves the focused card one column.
import { api, apiFull, qs } from '../api.js';
import { html, setHTML, ic, on, $, $$, avatar, empty, errorState, toast, openMenu, cap, debounce, reduced } from '../ui.js';
import { STAGES, openLeadDrawer } from './leadDrawer.js';
import { refresh } from '../store.js';

const COLOR = { new: '#0EA5E9', contacted: '#F59E0B', replied: '#8B5CF6', meeting: '#5B5BF0', won: '#22C55E', lost: '#EF4444' };

export async function mount(root) {
  // Each column is loaded server-side (filtered by stage and search) in pages, so large pipelines are never silently truncated.
  const PAGE = 100;
  let leads = [], filter = '', drag = null;
  const totals = {}, pages = {}; // per stage: total matching leads on the server, pages loaded
  const pos = (l) => Number(l.position) || 0;
  const col = (s) => leads.filter((l) => (l.pipeline_stage || 'new') === s).sort((a, b) => pos(a) - pos(b));
  async function loadStage(s, page) {
    const { data, headers } = await apiFull('GET', '/leads' + qs({ stage: s, q: filter, sort: 'position', page, page_size: PAGE }));
    totals[s] = Number(headers.get('X-Total-Count')) || data.length; pages[s] = page;
    return data;
  }
  async function loadAll() {
    const parts = await Promise.all(STAGES.map((s) => loadStage(s, 1)));
    leads = parts.flat();
  }
  try { await loadAll(); } catch (e) { setHTML(root, errorState(e.message)); on(root, 'click', '[data-act="retry"]', () => mount(root)); return {}; }
  const hasMore = (s) => col(s).length < (totals[s] || 0);

  setHTML(root, html`<div class="page-head"><div><h1>Pipeline</h1><p>Drag a lead between columns to update its stage. Prefer the keyboard? Use the "Move to" menu on a card, or Alt + Left/Right arrow while it is focused.</p></div>
      <div class="actions"><div class="input-wrap">${ic('search', 'icon-sm')}<input class="input" id="pf" type="search" placeholder="Filter board" aria-label="Filter board by name or company"></div></div></div>
    <div id="board"></div><div class="sr-only" id="live" role="status" aria-live="polite"></div>`);
  const board = $('#board', root), live = $('#live', root);

  function draw(focusId) {
    if (!leads.length && !filter && STAGES.every((s) => !totals[s])) { setHTML(board, html`<div class="card">${empty({ icon: 'kanban', title: 'Your pipeline is empty', text: 'Add leads and they appear here, ready to move from New to Won.', actions: [{ label: 'Add leads', href: '#/leads', primary: true }] })}</div>`); return; }
    setHTML(board, html`<div class="kanban" role="list">${STAGES.map((s) => { const items = col(s); return html`<section class="kcol" role="listitem" data-stage="${s}" aria-label="${cap(s)}, ${totals[s] || 0} leads">
      <div class="kcol-head"><span class="dot" data-css="--c:${COLOR[s]}"></span><h2 class="h-sm">${cap(s)}</h2><span class="count num">${totals[s] || 0}</span></div>
      <div class="klist" data-list="${s}">${items.length ? items.map((l) => html`<article class="kcard" draggable="true" tabindex="0" data-id="${l.id}" aria-label="${l.name}${l.company ? ', ' + l.company : ''}. Press M to move, Enter to open.">
        <div class="row">${avatar(l.name, 'sm')}<div class="grow truncate"><b>${l.name}</b><div class="muted truncate">${l.company || l.email || ''}</div></div>
        <button type="button" class="btn btn-ghost btn-icon btn-sm" data-move="${l.id}" aria-haspopup="menu" aria-label="Move ${l.name} to another stage">${ic('more')}</button></div>
        <div class="row between"><span class="badge ${l.status === 'qualified' ? 'b-ok' : ''}">${cap(l.status)}</span><span class="muted num">${l.lead_score || 0} pts</span></div></article>`) : html`<div class="kempty">${filter ? 'No matches' : 'Drop leads here'}</div>`}${hasMore(s) ? html`<button type="button" class="btn btn-sm btn-block" data-more="${s}">Load more (${totals[s] - items.length} not shown)</button>` : ''}</div></section>`; })}</div>`);
    if (focusId) { const c = $(`.kcard[data-id="${focusId}"]`, board); if (c) { c.focus({ preventScroll: true }); if (!reduced()) { c.classList.add('settle'); } } }
  }
  draw();

  // Moves a lead; position is computed between neighbours so order persists. Rolls back on failure.
  async function move(id, stage, index) {
    const l = leads.find((x) => x.id === id);
    if (!l) return;
    const prev = { stage: l.pipeline_stage, position: l.position, status: l.status };
    // `index` counts the cards visible in the column (what the user sees), so neighbours are the visible ids, not all leads.
    const others = col(stage).filter((x) => x.id !== id);
    const i = index === undefined ? others.length : Math.max(0, Math.min(index, others.length));
    const before = others[i - 1], after = others[i];
    const atEndWithMore = i === others.length && hasMore(stage);
    // Dropping at the end of a partly loaded column: let the server append after the whole column.
    const position = atEndWithMore ? undefined : before && after ? (pos(before) + pos(after)) / 2 : before ? pos(before) + 1000 : after ? pos(after) - 1000 : 1000;
    if (position !== undefined && prev.stage === stage && Number(prev.position) === position) return;
    l.pipeline_stage = stage; l.position = position === undefined ? (before ? pos(before) + 1000 : 1000) : position;
    if (stage === 'replied' && l.status !== 'do_not_contact' && !l.unsubscribed_at) l.status = 'replied';
    if (prev.stage !== stage) { totals[prev.stage] = Math.max(0, (totals[prev.stage] || 1) - 1); totals[stage] = (totals[stage] || 0) + 1; }
    draw(id);
    try {
      const row = await api.patch('/leads/' + id + '/stage', position === undefined ? { stage } : { stage, position });
      Object.assign(l, row);
      live.textContent = `${l.name} moved to ${cap(stage)}`;
      if (stage === 'replied' && l.status === 'replied') toast('Moved to Replied: lead marked as replied and sequences stopped', 'info');
      else if (stage === 'replied') toast('Moved to Replied. Status unchanged: this lead is do not contact or unsubscribed.', 'info');
      refresh();
    } catch (e) {
      l.pipeline_stage = prev.stage; l.position = prev.position; l.status = prev.status;
      if (prev.stage !== stage) { totals[stage] = Math.max(0, (totals[stage] || 1) - 1); totals[prev.stage] = (totals[prev.stage] || 0) + 1; }
      draw(id); toast(`Could not move ${l.name}: ${e.message}. Reverted.`, 'err');
    }
  }

  // ----- drag and drop -----
  const indicator = document.createElement('div'); indicator.className = 'kdrop';
  const clearOver = () => { $$('.kcol.over', board).forEach((c) => c.classList.remove('over')); indicator.remove(); };
  const indexAt = (list, y) => {
    const cards = $$('.kcard:not(.dragging)', list);
    for (let i = 0; i < cards.length; i++) { const r = cards[i].getBoundingClientRect(); if (y < r.top + r.height / 2) return { index: i, ref: cards[i] }; }
    return { index: cards.length, ref: null };
  };
  board.addEventListener('dragstart', (e) => {
    const c = e.target.closest && e.target.closest('.kcard'); if (!c) return;
    drag = c.dataset.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', drag);
    requestAnimationFrame(() => c.classList.add('dragging'));
  });
  board.addEventListener('dragover', (e) => {
    const colEl = e.target.closest && e.target.closest('.kcol'); if (!colEl || !drag) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'move';
    $$('.kcol.over', board).forEach((c) => { if (c !== colEl) c.classList.remove('over'); });
    colEl.classList.add('over');
    const list = $('.klist', colEl); const { ref } = indexAt(list, e.clientY);
    const empt = $('.kempty', list); if (empt) empt.remove();
    if (ref) list.insertBefore(indicator, ref); else list.appendChild(indicator);
  });
  board.addEventListener('dragleave', (e) => { if (!board.contains(e.relatedTarget)) clearOver(); });
  board.addEventListener('drop', (e) => {
    const colEl = e.target.closest && e.target.closest('.kcol'); if (!colEl || !drag) return;
    e.preventDefault();
    const { index } = indexAt($('.klist', colEl), e.clientY);
    const id = drag; drag = null; clearOver();
    move(id, colEl.dataset.stage, index);
  });
  board.addEventListener('dragend', () => { const dropped = drag === null; drag = null; clearOver(); $$('.dragging', board).forEach((c) => c.classList.remove('dragging')); if (!dropped) draw(); });

  // ----- keyboard / menu alternative -----
  const menuFor = (id, anchor) => {
    const l = leads.find((x) => x.id === id);
    openMenu(anchor, [{ heading: 'Move to' }, ...STAGES.map((s) => ({ label: cap(s), current: s === (l.pipeline_stage || 'new'), icon: 'arrow-right', onClick: () => move(id, s) })), { sep: true }, { label: 'Open lead', icon: 'eye', onClick: () => openLeadDrawer(id, { onChange: reload }) }]);
  };
  const reload = async () => { await loadAll(); draw(); };
  on(board, 'click', '[data-more]', async (e, b) => {
    const s = b.dataset.more; b.disabled = true;
    try { const rows = await loadStage(s, (pages[s] || 1) + 1); const have = new Set(leads.map((x) => x.id)); leads.push(...rows.filter((x) => !have.has(x.id))); draw(); }
    catch (err) { b.disabled = false; toast(err.message, 'err'); }
  });
  on(board, 'click', '[data-move]', (e, b) => { e.stopPropagation(); menuFor(b.dataset.move, b); });
  on(board, 'click', '.kcard', (e, c) => { if (!e.target.closest('button')) openLeadDrawer(c.dataset.id, { onChange: reload }); });
  board.addEventListener('keydown', (e) => {
    const c = e.target.closest && e.target.closest('.kcard'); if (!c || e.target !== c) return;
    const l = leads.find((x) => x.id === c.dataset.id), i = STAGES.indexOf(l.pipeline_stage || 'new');
    if (e.altKey && e.key === 'ArrowRight' && i < STAGES.length - 1) { e.preventDefault(); move(l.id, STAGES[i + 1]); }
    else if (e.altKey && e.key === 'ArrowLeft' && i > 0) { e.preventDefault(); move(l.id, STAGES[i - 1]); }
    else if (e.key === 'm' || e.key === 'M') { e.preventDefault(); menuFor(l.id, $('[data-move]', c)); }
    else if (e.key === 'Enter') { e.preventDefault(); openLeadDrawer(l.id, { onChange: reload }); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { const sib = e.key === 'ArrowDown' ? c.nextElementSibling : c.previousElementSibling; if (sib && sib.classList.contains('kcard')) { e.preventDefault(); sib.focus(); } }
  });
  $('#pf', root).addEventListener('input', debounce(async (e) => { filter = e.target.value.trim(); try { await loadAll(); draw(); } catch (err) { toast(err.message, 'err'); } }, 250));
  return {};
}
