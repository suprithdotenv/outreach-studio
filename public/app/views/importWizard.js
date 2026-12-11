// CSV import wizard: upload -> map columns -> review (server preview, dedupe) -> result.
import { api } from '../api.js';
import { html, ic, openModal, busy, toast, downloadText, cap, setHTML, on } from '../ui.js';
import { refresh } from '../store.js';

const TARGETS = [['name', 'Name', true], ['email', 'Email'], ['company', 'Company'], ['job_title', 'Job title'], ['linkedin_url', 'LinkedIn URL'], ['industry', 'Industry'], ['location', 'Location'], ['notes', 'Notes']];
const STEPS = ['Upload', 'Map columns', 'Review', 'Done'];
const SAMPLE = 'name,email,company,job_title,industry,location\n"Ada Lovelace",ada@example.com,"Analytical Engines, Ltd",CTO,Software,London\n"Grace Hopper",grace@example.com,Navy Labs,Director of Engineering,Defense,Arlington\n';
const MAX_BYTES = 900 * 1024; // the API accepts 1 MB JSON bodies

function parseCsv(text) {
  const rows = []; let row = [], f = '', q = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(f); f = ''; if (row.some((x) => x.trim())) rows.push(row); row = []; }
    else f += c;
  }
  row.push(f); if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}

export function openImportWizard({ onDone, campaigns = [] } = {}) {
  const S = { step: 0, csv: '', headers: [], rows: [], mapping: {}, preview: null, result: null, onDup: 'skip', campaign: '', fileName: '' };
  const m = openModal({ title: 'Import leads from CSV', size: 'lg', persistent: true, body: html``, footer: html`` });
  const root = m.el;

  const header = () => html`<ol class="stepper mb-4" aria-label="Import steps">${STEPS.map((s, i) => html`<li class="${i < S.step ? 'is-done' : i === S.step ? 'is-active' : ''}" ${i === S.step ? html`aria-current="step"` : ''}><span class="n">${i < S.step ? ic('check', 'icon-sm') : i + 1}</span><span>${s}</span></li>`)}</ol>`;
  const draw = (body, footer) => { m.setBody(html`${header()}${body}`); m.setFoot(footer); };
  const err = (msg) => { const e = root.querySelector('#iw-err'); if (e) { e.textContent = msg || ''; e.classList.toggle('hide', !msg); } };

  function stepUpload() {
    S.step = 0;
    draw(html`<div class="drop" id="iw-drop" tabindex="0" role="button" aria-label="Choose a CSV file or drop it here">
        <div class="empty-icon">${ic('upload', 'icon-lg')}</div><h3 class="mt-2">Drop a CSV here, or choose a file</h3>
        <p class="muted mt-2">First row must be a header. Up to 2,000 rows. Duplicates are detected by email.</p>
        <div class="row-wrap mt-3" data-center><label class="btn btn-primary" for="iw-file">Choose file</label><input type="file" id="iw-file" accept=".csv,text/csv" class="sr-only"><button type="button" class="btn" data-act="sample">${ic('download', 'icon-sm')} Sample CSV</button></div></div>
      <details class="mt-4"><summary class="muted">Or paste CSV text</summary><textarea class="textarea mt-2 mono" id="iw-paste" placeholder="name,email,company"></textarea><button type="button" class="btn btn-sm mt-2" data-act="use-paste">Use pasted text</button></details>
      <div class="form-error hide mt-3" id="iw-err" role="alert"></div>`,
    html`<button type="button" class="btn" data-x>Cancel</button>`);
    const drop = root.querySelector('#iw-drop');
    ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
    drop.addEventListener('drop', (e) => { const f = e.dataTransfer.files[0]; if (f) readFile(f); });
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); root.querySelector('#iw-file').click(); } });
    root.querySelector('#iw-file').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) readFile(f); });
  }
  async function readFile(f) {
    if (f.size > MAX_BYTES) return err('That file is too large (limit about 900 KB). Split it into smaller files.');
    S.fileName = f.name; await loadText(await f.text());
  }
  async function loadText(text) {
    const t = parseCsv(text);
    if (t.length < 2) return err('The CSV needs a header row and at least one data row.');
    if (text.length > MAX_BYTES) return err('That text is too large (limit about 900 KB).');
    if (t.length - 1 > 2000) return err('At most 2,000 rows per import. Split the file.');
    S.csv = text; S.headers = t[0].map((h) => h.trim()); S.rows = t.slice(1);
    S.mapping = {};
    try { const p = await api.post('/leads/import/preview', { csv: text }); S.mapping = p.mapping || {}; } catch (e) { /* no name column found: user maps manually */ }
    stepMap();
  }
  function stepMap() {
    S.step = 1;
    draw(html`<p class="muted mb-3">${S.fileName ? S.fileName + ': ' : ''}${S.rows.length} rows found. Match your columns to lead fields. We guessed where we could.</p>
      <div>${TARGETS.map(([k, label, req]) => html`<div class="map-row"><label for="map-${k}"><b>${label}</b>${req ? html` <span class="badge b-warn">required</span>` : ''}</label><span class="faint" aria-hidden="true">${ic('arrow-right', 'icon-sm')}</span>
        <select class="select" id="map-${k}" data-field="${k}"><option value="">Do not import</option>${S.headers.map((h) => html`<option value="${h}" ${S.mapping[k] === h ? 'selected' : ''}>${h}</option>`)}</select></div>`)}</div>
      <div class="form-error hide mt-3" id="iw-err" role="alert"></div>`,
    html`<button type="button" class="btn" data-act="back-upload">Back</button><button type="button" class="btn btn-primary" data-act="to-review">Review import ${ic('arrow-right', 'icon-sm')}</button>`);
  }
  async function stepReview(btn) {
    const mapping = {};
    root.querySelectorAll('[data-field]').forEach((s) => { if (s.value) mapping[s.dataset.field] = s.value; });
    if (!mapping.name) return err('Choose which column holds the lead name.');
    S.mapping = mapping;
    await busy(btn, async () => { S.preview = await api.post('/leads/import/preview', { csv: S.csv, mapping }); drawReview(); });
  }
  function drawReview() {
    S.step = 2;
    const p = S.preview;
    draw(html`<div class="stat-row mb-4"><div class="stat"><b>${p.total_rows}</b><span class="muted">rows</span></div><div class="stat"><b class="grad-text">${p.will_create}</b><span class="muted">new leads</span></div>
        <div class="stat"><b>${p.duplicate_count}</b><span class="muted">duplicates</span></div><div class="stat"><b>${p.invalid_count}</b><span class="muted">invalid</span></div></div>
      ${p.sample && p.sample.length ? html`<div class="card"><div class="table-wrap"><table class="tbl"><caption class="sr-only">First rows of your file</caption><thead><tr>${S.headers.map((h) => html`<th scope="col">${h}</th>`)}</tr></thead><tbody>${p.sample.map((r) => html`<tr>${S.headers.map((h, i) => html`<td>${r[i] || ''}</td>`)}</tr>`)}</tbody></table></div></div>` : ''}
      ${p.duplicate_count ? html`<fieldset class="mt-4"><legend class="label">${p.duplicate_count} rows match an existing lead or repeat inside the file. What should happen?</legend>
        <label class="row mt-2"><input type="radio" name="ondup" value="skip" ${S.onDup === 'skip' ? 'checked' : ''}> Skip duplicates (keep existing data)</label>
        <label class="row mt-2"><input type="radio" name="ondup" value="update" ${S.onDup === 'update' ? 'checked' : ''}> Update existing leads with the new values</label></fieldset>` : ''}
      ${p.invalid_count ? html`<div class="banner warn mt-4">${ic('alert')}<div><b>${p.invalid_count} rows will be skipped.</b><ul class="mt-2">${p.invalid.slice(0, 6).map((x) => html`<li>Line ${x.line}: ${x.error}</li>`)}</ul></div></div>` : ''}
      ${campaigns.length ? html`<div class="field mt-4"><label for="iw-camp">Attach new leads to a campaign (optional)</label><select class="select" id="iw-camp"><option value="">No campaign</option>${campaigns.map((c) => html`<option value="${c.id}" ${S.campaign === c.id ? 'selected' : ''}>${c.name}</option>`)}</select></div>` : ''}
      <div class="form-error hide mt-3" id="iw-err" role="alert"></div>`,
    html`<button type="button" class="btn" data-act="back-map">Back</button><button type="button" class="btn btn-primary" data-act="do-import" ${p.will_create + (S.onDup === 'update' ? p.duplicate_count : 0) === 0 ? 'disabled' : ''}>${ic('upload', 'icon-sm')} Import ${p.will_create} lead${p.will_create === 1 ? '' : 's'}</button>`);
  }
  async function doImport(btn) {
    const body = { csv: S.csv, mapping: S.mapping, onDuplicate: S.onDup };
    const camp = root.querySelector('#iw-camp'); if (camp && camp.value) body.campaign_id = camp.value;
    await busy(btn, async () => { S.result = await api.post('/leads/import', body); S.step = 3; drawDone(); refresh(); if (onDone) onDone(); });
  }
  function drawDone() {
    const r = S.result;
    S.step = 4;
    draw(html`<div class="empty"><div class="empty-icon">${ic('check', 'icon-lg')}</div><h3>Import complete</h3>
      <div class="stat-row mt-3"><div class="stat"><b>${r.created}</b><span class="muted">created</span></div><div class="stat"><b>${r.updated}</b><span class="muted">updated</span></div><div class="stat"><b>${r.skipped}</b><span class="muted">skipped</span></div><div class="stat"><b>${(r.invalid || []).length}</b><span class="muted">invalid</span></div></div></div>
      ${(r.invalid || []).length ? html`<details class="mt-3"><summary>Why some rows were skipped</summary><ul class="mt-2">${r.invalid.slice(0, 20).map((x) => html`<li>Line ${x.line}: ${x.error}</li>`)}</ul></details>` : ''}`,
    html`<button type="button" class="btn btn-primary" data-x>Done</button>`);
    root.querySelector('.stepper').querySelectorAll('li').forEach((li) => li.classList.add('is-done'));
  }

  on(root, 'click', '[data-act]', (e, b) => {
    const a = b.dataset.act;
    if (a === 'sample') downloadText('reachwise-sample-leads.csv', SAMPLE);
    else if (a === 'use-paste') { const v = root.querySelector('#iw-paste').value; if (!v.trim()) err('Paste some CSV text first.'); else loadText(v); }
    else if (a === 'back-upload') stepUpload();
    else if (a === 'to-review') stepReview(b);
    else if (a === 'back-map') stepMap();
    else if (a === 'do-import') doImport(b);
  });
  root.addEventListener('change', (e) => {
    if (e.target.name === 'ondup') { S.onDup = e.target.value; drawReview(); root.querySelector('input[name="ondup"]:checked').focus(); }
    if (e.target.id === 'iw-camp') S.campaign = e.target.value;
  });
  stepUpload();
  return m;
}
