// Find people: describe who you want to reach -> AI web search -> pick candidates -> add as leads (+ bulk LinkedIn drafts).
import { api } from '../api.js';
import { html, setHTML, ic, on, $, empty, busy, toast, banner } from '../ui.js';
import { store, refresh } from '../store.js';
import { go } from '../router.js';

const httpsOnly = (u) => (/^https:\/\//i.test(u || '') ? u : '');

export async function mount(root) {
  let status = { can_search: false, ai: 'template' };
  let campaigns = [];
  let cands = []; let icp = null; let sel = new Set(); let searching = false; let lastForm = {};
  try { [status, campaigns] = await Promise.all([api.get('/discover/status'), api.get('/campaigns')]); } catch (e) { /* shown by banner below */ }

  const results = () => {
    if (searching) return html`<div class="card card-pad"><b>Searching the web...</b><p class="muted">This usually takes 1 to 3 minutes. Every person returned comes with the public page that shows them.</p></div>`;
    if (!cands.length) return html``;
    const n = sel.size;
    return html`<div class="card"><div class="table-wrap"><table class="tbl cardify"><thead><tr><th class="w-check" scope="col"><input type="checkbox" id="pick-all" aria-label="Select all" ${n === cands.length ? 'checked' : ''}></th><th scope="col">Person</th><th scope="col">Role</th><th scope="col">Where they are listed</th></tr></thead><tbody>
      ${cands.map((c, i) => html`<tr><td class="w-check"><input type="checkbox" data-pick="${i}" aria-label="Select ${c.name}" ${sel.has(i) ? 'checked' : ''}></td>
        <td><b>${c.name}</b>${c.location ? html`<div class="muted">${c.location}</div>` : ''}${httpsOnly(c.linkedin_url) ? html`<div><a href="${c.linkedin_url}" target="_blank" rel="noopener noreferrer">LinkedIn profile</a></div>` : html`<div class="muted">No LinkedIn URL found</div>`}</td>
        <td>${c.job_title || ''}${c.company ? html`<div class="muted">${c.company}</div>` : ''}</td>
        <td>${httpsOnly(c.evidence_url) ? html`<a href="${c.evidence_url}" target="_blank" rel="noopener noreferrer">Source page</a>` : ''}${c.evidence_note ? html`<div class="muted">${c.evidence_note}</div>` : ''}</td></tr>`)}
    </tbody></table></div></div>
    <div class="card card-pad mt-3"><div class="col gap-3">
      <label class="row-wrap"><input type="checkbox" id="dr-on" checked> Write a LinkedIn draft for each person (they go to the Review Queue; nothing is sent)</label>
      <div class="field"><label for="dr-ctx">What should the messages be about? (optional)</label><textarea class="textarea" id="dr-ctx" rows="2" maxlength="500" placeholder="e.g. I admire their work on X and would like to connect">${lastForm.offer || ''}</textarea></div>
      <div class="row-wrap"><button type="button" class="btn btn-primary" id="add-go" ${n ? '' : 'disabled'}>${ic('plus', 'icon-sm')} Add ${n || ''} selected</button><span class="muted">Check the source pages before you reach out. Drafts use only the details shown here.</span></div></div></div>`;
  };

  const draw = () => {
    const opts = campaigns.map((c) => html`<option value="${c.id}">${c.name}</option>`);
    setHTML(root, html`<div class="page-head"><div><h1>Find people</h1><p>Describe who you want to reach. Reachwise searches public pages for matching people and shows you where it found each one.</p></div></div>
      ${status.can_search ? '' : banner('warn', 'AI web search is not configured. Set ANTHROPIC_API_KEY, or run locally with LLM_PROVIDER=claude-cli (the claude CLI), then restart.')}
      <div class="card card-pad"><form id="df" class="form-grid" novalidate>
        <div class="field full"><label for="df-desc">Who do you want to reach? *</label><textarea class="textarea" id="df-desc" rows="3" maxlength="1500" placeholder="e.g. Founders of early-stage AI startups in India who recently raised a seed round">${lastForm.description || ''}</textarea></div>
        <div class="field full"><label for="df-offer">Why are you reaching out? (optional)</label><textarea class="textarea" id="df-offer" rows="2" maxlength="500" placeholder="e.g. I'm a developer looking to learn from founders and explore collaborations">${lastForm.offer || ''}</textarea></div>
        <div class="field"><label for="df-camp">Add them to</label><select class="select" id="df-camp"><option value="">A new campaign</option>${opts}</select></div>
        <div class="field"><label for="df-name">New campaign name</label><input class="input" id="df-name" maxlength="200" placeholder="e.g. AI founders, India" value="${lastForm.name || ''}"></div>
        <div class="field"><label for="df-limit">How many to find</label><select class="select" id="df-limit"><option>5</option><option selected>10</option><option>15</option></select></div>
        <div class="field full"><button type="submit" class="btn btn-primary" id="df-go" ${status.can_search && !searching ? '' : 'disabled'}>${ic('search', 'icon-sm')} Find people</button></div>
      </form></div>
      <div id="res" class="mt-3"></div>`);
    setHTML($('#res', root), results());
  };
  draw();

  on(root, 'submit', '#df', async (e) => {
    e.preventDefault();
    const description = $('#df-desc', root).value.trim(); const offer = $('#df-offer', root).value.trim();
    if (!description) { toast('Describe who you want to reach first', 'err'); return; }
    lastForm = { description, offer, name: $('#df-name', root).value.trim(), camp: $('#df-camp', root).value, limit: $('#df-limit', root).value };
    searching = true; cands = []; sel = new Set(); draw(); $('#df-desc', root).value = description; $('#df-offer', root).value = offer; $('#df-name', root).value = lastForm.name;
    try {
      icp = await api.post('/discover/parse', { description, offer });
      const r = await api.post('/discover/search', { icp: { ...icp, description }, limit: Number(lastForm.limit) });
      cands = r.candidates; sel = new Set(cands.map((_, i) => i));
      toast(cands.length ? `Found ${cands.length} ${cands.length === 1 ? 'person' : 'people'}` : 'No matching people found. Try describing the audience differently.', cands.length ? 'ok' : 'info');
    } catch (x) { toast(x.message, 'err'); }
    searching = false; const keep = lastForm; draw();
    $('#df-desc', root).value = keep.description; $('#df-offer', root).value = keep.offer; $('#df-name', root).value = keep.name; $('#df-camp', root).value = keep.camp || ''; $('#df-limit', root).value = keep.limit;
  });

  root.addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'pick-all') { sel = t.checked ? new Set(cands.map((_, i) => i)) : new Set(); setHTML($('#res', root), results()); }
    else if (t.dataset.pick !== undefined) { const i = Number(t.dataset.pick); t.checked ? sel.add(i) : sel.delete(i); setHTML($('#res', root), results()); }
  });

  on(root, 'click', '#add-go', (e, btn) => busy(btn, async () => {
    const picked = [...sel].map((i) => cands[i]);
    const draft = $('#dr-on', root).checked ? { context: $('#dr-ctx', root).value.trim() || undefined } : undefined;
    const body = { candidates: picked, icp: { ...icp, description: lastForm.description }, offer: lastForm.offer || undefined, draft };
    if (lastForm.camp) body.campaign_id = lastForm.camp; else body.campaign_name = lastForm.name || undefined;
    const r = await api.post('/discover/accept', body);
    const parts = [`${r.added.length} added`]; if (r.skipped.length) parts.push(`${r.skipped.length} skipped (already leads or invalid)`); if (draft) parts.push(`${r.drafts} drafts in the Review Queue`);
    toast(parts.join(', '), r.added.length ? 'ok' : 'info');
    if (r.draft_errors.length) toast(`${r.draft_errors.length} drafts failed: ${r.draft_errors[0].error}`, 'err');
    await refresh(['counts']);
    go(draft && r.drafts ? 'queue' : 'leads');
  }));
}
