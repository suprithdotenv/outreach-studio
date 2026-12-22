// History, memory, the CSV import dialog and the shared dialog behaviour.
import { api } from '../api.js';
import { $, h, sentenceCase, confirmButton } from './dom.js';

const fail = (list, e, retry) => list.replaceChildren(h('li', { class: 'error-text' }, e.message || 'Could not load.', ' ', h('button', { type: 'button', class: 'btn small', text: 'Retry', onclick: retry })));

// Native modal dialogs give focus trapping and Esc; we add backdrop-click close and focus restore.
export function openDialog(dialog) {
  if (dialog.open) return;
  const from = document.activeElement;
  dialog.showModal();
  dialog.addEventListener('close', () => { if (from && from.isConnected && from.offsetParent !== null) from.focus(); else if (from) $('input').focus({ preventScroll: true }); }, { once: true });
}
export function wireDialogs() {
  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
    dialog.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => dialog.close()));
  }
}

export function createHistory({ currentId, open, fresh }) {
  const list = $('history-list');
  async function load() {
    list.replaceChildren(h('li', { class: 'muted', text: 'Loading' }));
    let rows;
    try { rows = await api.get('/brain/conversations'); } catch (e) { fail(list, e, load); return; }
    if (!rows.length) { list.replaceChildren(h('li', { class: 'muted', text: 'No conversations yet.' })); return; }
    list.replaceChildren(...rows.map((c) => {
      const li = h('li', { class: 'row' });
      let armed = false;
      const del = h('button', {
        type: 'button', class: 'btn ghost small', text: 'Delete', 'aria-label': `Delete ${c.title || 'conversation'}`, onclick: async () => {
          if (!armed) { armed = true; del.textContent = 'Confirm delete'; return; }
          try { await api.del(`/brain/conversations/${c.id}`); li.remove(); if (c.id === currentId()) fresh(); } catch (e) { del.textContent = 'Failed, retry'; }
        },
      });
      li.append(h('button', { type: 'button', class: 'row-main', 'aria-current': c.id === currentId() ? 'true' : null, onclick: () => { $('history').close(); open(c.id); } },
        h('span', { text: c.title || 'Untitled' }), h('small', { class: 'muted', text: c.updated_at ? new Date(c.updated_at).toLocaleDateString([], { day: 'numeric', month: 'short' }) : '' })), del);
      return li;
    }));
  }
  $('new-conversation').addEventListener('click', () => { $('history').close(); fresh(); });
  return { show() { openDialog($('history')); load(); } };
}

export function createMemory() {
  const list = $('memory-list'), all = $('forget-all');
  let armed = false;
  function item(m) {
    const li = h('li', { class: 'row memory-row' });
    const view = () => li.replaceChildren(h('p', { class: 'row-main', text: m.text }),
      h('button', { type: 'button', class: 'btn ghost small', text: 'Edit', onclick: edit }),
      confirmButton('Delete', 'Confirm delete', 'btn ghost small', async (b) => { try { await api.del(`/brain/memories/${m.id}`); li.remove(); if (!list.children.length) load(); } catch (err) { b.textContent = 'Failed, retry'; } }));
    function edit() {
      const input = h('textarea', { rows: 3, maxlength: 300, 'aria-label': 'Memory text' });
      input.value = m.text;
      li.replaceChildren(input,
        h('button', { type: 'button', class: 'btn small', text: 'Save', onclick: async (e) => { const text = input.value.trim(); if (!text) return; try { await api.put(`/brain/memories/${m.id}`, { text }); m.text = text; view(); } catch (err) { e.target.textContent = err.message; } } }),
        h('button', { type: 'button', class: 'btn ghost small', text: 'Cancel', onclick: view }));
      input.focus();
    }
    view();
    return li;
  }
  async function load() {
    armed = false; all.textContent = 'Forget everything'; all.hidden = true;
    list.replaceChildren(h('li', { class: 'muted', text: 'Loading' }));
    let rows;
    try { rows = await api.get('/brain/memories'); } catch (e) { fail(list, e, load); return; }
    all.hidden = !rows.length;
    list.replaceChildren(...(rows.length ? rows.map(item) : [h('li', { class: 'muted', text: 'Nothing remembered yet.' })]));
  }
  all.addEventListener('click', async () => {
    if (!armed) { armed = true; all.textContent = 'Tap again to forget everything'; return; }
    try { await api.del('/brain/memories'); load(); } catch (e) { all.textContent = e.message; }
  });
  return { show() { openDialog($('memory')); load(); } };
}

export function createImport({ done }) {
  const dialog = $('import'), bodyEl = $('import-body'), file = $('csv-file');
  const close = () => h('button', { type: 'button', class: 'btn ghost', text: 'Close', onclick: () => dialog.close() });
  const show = (...nodes) => { bodyEl.replaceChildren(...nodes.filter(Boolean)); openDialog(dialog); };
  async function preview(f) {
    if (f.size > 900_000) { show(h('p', { class: 'error-text', text: 'That file is too large. Keep it under 900 KB.' }), close()); return; }
    show(h('p', { class: 'muted', text: 'Reading the file' }));
    let csv, p;
    try { csv = await f.text(); p = await api.post('/leads/import/preview', { csv }); } catch (e) { show(h('p', { class: 'error-text', text: e.message }), close()); return; }
    const confirm = h('button', {
      type: 'button', class: 'btn primary', text: `Import ${p.will_create} contact${p.will_create === 1 ? '' : 's'}`, disabled: !p.will_create,
      onclick: async () => {
        confirm.disabled = true;
        try { const r = await api.post('/leads/import', { csv, onDuplicate: 'skip' }); dialog.close(); done(`Imported ${r.imported} contact${r.imported === 1 ? '' : 's'} from ${f.name}.`); }
        catch (e) { confirm.disabled = false; bodyEl.append(h('p', { class: 'error-text', role: 'alert', text: e.message })); }
      },
    });
    show(h('p', { text: `${f.name}: ${p.total_rows} rows.` }),
      h('ul', {},
        h('li', { text: `New contacts to add: ${p.will_create}` }),
        h('li', { text: `Duplicates to skip: ${p.duplicate_count}` }),
        h('li', { text: `Invalid rows to skip: ${p.invalid_count}` })),
      p.mapping && h('p', { class: 'muted', text: 'Columns used: ' + (Object.entries(p.mapping).map(([k, v]) => `${sentenceCase(k)} from "${v}"`).join(', ') || 'none') }),
      h('div', { class: 'actions' }, confirm, h('button', { type: 'button', class: 'btn ghost', text: 'Cancel', onclick: () => dialog.close() })));
  }
  $('attach').addEventListener('click', () => file.click());
  file.addEventListener('change', () => { const f = file.files[0]; file.value = ''; if (f) preview(f); });
}
