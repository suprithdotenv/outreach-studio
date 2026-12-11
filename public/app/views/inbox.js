// Replies inbox: log replies, mark meeting / do-not-contact, follow-ups, and the suppression list.
import { api, qs } from '../api.js';
import { html, setHTML, ic, on, $, badge, avatar, empty, errorState, openModal, confirmDialog, busy, run, toast, copyText, cap, ago, fmtDate, debounce } from '../ui.js';
import { refresh } from '../store.js';
import { openLeadDrawer, openReplyModal } from './leadDrawer.js';

let tab = 'replies';

export async function mount(root) {
  let data = { replies: [], followups: [], sup: [] };
  const load = async () => {
    const [replies, followups, sup] = await Promise.all([api.get('/replies'), api.get('/followups'), api.get('/suppressions')]);
    data = { replies, followups, sup };
  };
  try { await load(); } catch (e) { setHTML(root, errorState(e.message)); on(root, 'click', '[data-act="retry"]', () => mount(root)); return {}; }
  const pendingFu = () => data.followups.filter((f) => f.status === 'pending');

  const repliesPanel = () => html`<div class="card">${data.replies.length ? data.replies.map((r) => html`<div class="reply-item">${avatar(r.lead ? r.lead.name : '?')}<div class="grow"><div class="row-wrap"><b>${r.lead ? r.lead.name : 'Unknown lead'}</b><span class="muted">${r.lead ? r.lead.company || '' : ''}</span>${r.lead ? badge(r.lead.pipeline_stage || 'new', 'primary') : ''}<span class="faint right">${ago(r.created_at)}</span></div>
      <p class="mt-2 pre">${r.content || html`<span class="faint">Reply logged without text</span>`}</p>
      <div class="row-wrap mt-3">${r.lead ? html`<button type="button" class="btn btn-sm" data-open="${r.lead.id}">${ic('eye', 'icon-sm')} Open lead</button><button type="button" class="btn btn-sm" data-meeting="${r.lead.id}">${ic('calendar', 'icon-sm')} Meeting booked</button><button type="button" class="btn btn-sm btn-danger" data-dnc="${r.lead.id}" data-name="${r.lead.name}">${ic('ban', 'icon-sm')} Do not contact</button>` : ''}</div></div></div>`)
    : empty({ icon: 'inbox', title: 'No replies yet', text: 'Replies appear here when they arrive through your email provider webhook, or when you log one by hand. Logging a reply stops that lead\'s sequence.', actions: [{ label: 'Log a reply', act: 'log', primary: true }] })}</div>`;
  const fuPanel = () => html`<div class="card">${data.followups.length ? html`<div class="table-wrap"><table class="tbl cardify"><caption class="sr-only">Follow-ups</caption><thead><tr><th scope="col">Lead</th><th scope="col">Suggested follow-up</th><th scope="col">Due</th><th scope="col">Status</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead><tbody>${data.followups.map((f) => html`<tr><td><b>${f.lead ? f.lead.name : 'Lead'}</b><small class="muted">${f.lead ? f.lead.company || '' : ''}</small></td><td><div class="pre" data-clamp>${f.suggested_message}</div><small class="muted">${f.next_action || ''}</small></td><td class="muted" data-label="Due">${f.due_at ? fmtDate(f.due_at) : '-'}</td><td data-label="Status">${badge(f.status)}</td>
        <td>${f.status === 'pending' ? html`<div class="row-wrap"><button type="button" class="btn btn-sm" data-fcopy="${f.id}">${ic('copy', 'icon-sm')} Copy</button><button type="button" class="btn btn-sm btn-ok" data-fsent="${f.id}">Mark sent</button><button type="button" class="btn btn-sm btn-ghost" data-fskip="${f.id}">Skip</button></div>` : ''}</td></tr>`)}</tbody></table></div>`
    : empty({ icon: 'clock', title: 'No follow-ups', text: 'After you have sent a message you can draft a follow-up here. It is safety-checked like everything else.', actions: [{ label: 'Draft a follow-up', act: 'gen-fu', primary: true }] })}</div>`;
  const supPanel = () => html`<div class="card">${data.sup.length ? html`<div class="table-wrap"><table class="tbl cardify"><caption class="sr-only">Suppression list</caption><thead><tr><th scope="col">Email</th><th scope="col">Reason</th><th scope="col">Added</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead><tbody>${data.sup.map((s) => html`<tr><td><b>${s.email}</b></td><td data-label="Reason">${badge(s.reason)}</td><td class="muted" data-label="Added">${fmtDate(s.created_at)}</td><td>${['do_not_contact', 'bounce'].includes(s.reason) ? html`<button type="button" class="btn btn-sm btn-ghost" data-unsup="${s.id}" aria-label="Remove ${s.email} from suppression list">Remove</button>` : html`<span class="faint">Permanent</span>`}</td></tr>`)}</tbody></table></div>`
    : empty({ icon: 'ban', title: 'Nobody is suppressed', text: 'Addresses that unsubscribe, bounce or complain are added automatically and never emailed again. You can add one by hand too.', actions: [{ label: 'Add an address', act: 'add-sup', primary: true }] })}</div>`;

  const draw = () => setHTML(root, html`<div class="page-head"><div><h1>Replies</h1><p>Track who answered, stop sequences when someone replies, and keep opt-outs honored.</p></div>
      <div class="actions"><button type="button" class="btn btn-primary" data-act="log">${ic('reply', 'icon-sm')} Log a reply</button></div></div>
    <div class="tabs mb-4" role="tablist" aria-label="Inbox sections">${[['replies', 'Replies', data.replies.length], ['followups', 'Follow-ups', pendingFu().length], ['sup', 'Suppression list', data.sup.length]].map(([k, l, n]) => html`<button type="button" class="tab" role="tab" data-tab="${k}" aria-selected="${String(k === tab)}">${l} <span class="count">${n}</span></button>`)}</div>
    <div role="tabpanel">${tab === 'replies' ? repliesPanel() : tab === 'followups' ? fuPanel() : supPanel()}</div>`);
  draw();
  const reload = async () => { await load(); draw(); refresh(); };

  // lead picker modal shared by "log reply" and "draft follow-up"
  function pickLead(title, cta, onPick, extra = html``) {
    let leads = [];
    const m = openModal({ title, size: 'sm', body: html`<div class="col gap-3"><div class="field"><label for="pl-q">Find a lead</label><input class="input" id="pl-q" type="search" placeholder="Search by name, company or email"></div><div class="field"><label for="pl-lead">Lead</label><select class="select" id="pl-lead"></select></div>${extra}</div>`, footer: html`<button type="button" class="btn" data-x>Cancel</button><button type="button" class="btn btn-primary" id="pl-go">${cta}</button>` });
    const fill = async () => { leads = await api.get('/leads' + qs({ q: m.el.querySelector('#pl-q').value.trim(), page: 1, page_size: 50, sort: 'name' })).catch(() => []); setHTML(m.el.querySelector('#pl-lead'), html`${leads.length ? leads.map((l) => html`<option value="${l.id}">${l.name}${l.company ? ' (' + l.company + ')' : ''}</option>`) : html`<option value="">No leads found</option>`}`); };
    m.el.querySelector('#pl-q').addEventListener('input', debounce(fill, 250)); fill();
    m.el.querySelector('#pl-go').addEventListener('click', (e) => busy(e.currentTarget, async () => { const id = m.el.querySelector('#pl-lead').value; if (!id) throw new Error('Choose a lead first'); await onPick(leads.find((l) => l.id === id), m); }));
  }

  on(root, 'click', '[data-tab]', (e, b) => { tab = b.dataset.tab; draw(); $(`[data-tab="${tab}"]`, root).focus(); });
  on(root, 'click', '[data-act]', (e, b) => {
    const a = b.dataset.act;
    if (a === 'log') pickLead('Log a reply', 'Continue', (lead, m) => { m.close(); openReplyModal(lead, reload); });
    else if (a === 'gen-fu') pickLead('Draft a follow-up', 'Generate', async (lead, m) => { await api.post('/followups/generate', { lead_id: lead.id }); toast('Follow-up drafted'); m.close(); tab = 'followups'; await reload(); });
    else if (a === 'add-sup') addSuppression();
  });
  on(root, 'click', '[data-open]', (e, b) => openLeadDrawer(b.dataset.open, { onChange: reload }));
  on(root, 'click', '[data-meeting]', (e, b) => busy(b, async () => { await api.patch(`/leads/${b.dataset.meeting}/stage`, { stage: 'meeting' }); toast('Moved to Meeting in your pipeline'); await reload(); }));
  on(root, 'click', '[data-dnc]', async (e, b) => { if (await confirmDialog(`Mark ${b.dataset.name} as do not contact?`, 'Their sequences stop and their address is added to the suppression list.', { confirmText: 'Do not contact', danger: true })) { await run(() => api.put('/leads/' + b.dataset.dnc, { status: 'do_not_contact' }), 'Marked do not contact'); await reload(); } });
  on(root, 'click', '[data-fcopy]', async (e, b) => { const f = data.followups.find((x) => x.id === b.dataset.fcopy); toast((await copyText(f.suggested_message)) ? 'Copied' : 'Copy failed', 'ok'); });
  on(root, 'click', '[data-fsent]', (e, b) => busy(b, async () => { await api.post(`/followups/${b.dataset.fsent}/mark-sent`); toast('Follow-up marked as sent'); await reload(); }));
  on(root, 'click', '[data-fskip]', (e, b) => busy(b, async () => { await api.post(`/followups/${b.dataset.fskip}/skip`); toast('Skipped'); await reload(); }));
  on(root, 'click', '[data-unsup]', async (e, b) => { if (await confirmDialog('Remove from suppression list?', 'This address could be emailed again. Only do this if the person asked to hear from you.', { confirmText: 'Remove', danger: true })) { await run(() => api.del('/suppressions/' + b.dataset.unsup), 'Removed'); await reload(); } });

  function addSuppression() {
    const m = openModal({ title: 'Add to suppression list', size: 'sm', body: html`<div class="col gap-3"><div class="field"><label for="su-e">Email address</label><input class="input" id="su-e" type="email" autocomplete="off"></div><div class="field"><label for="su-r">Reason</label><select class="select" id="su-r"><option value="do_not_contact">Do not contact</option><option value="bounce">Bounced</option></select></div></div>`, footer: html`<button type="button" class="btn" data-x>Cancel</button><button type="button" class="btn btn-primary" id="su-go">Add</button>` });
    m.el.querySelector('#su-go').addEventListener('click', (e) => busy(e.currentTarget, async () => { await api.post('/suppressions', { email: m.el.querySelector('#su-e').value.trim(), reason: m.el.querySelector('#su-r').value }); toast('Added'); m.close(); tab = 'sup'; await reload(); }));
  }
  return {};
}
