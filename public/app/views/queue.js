// Review queue: every message is safety-checked server-side; FAIL cannot be approved or sent (the UI mirrors that, the API enforces it).
import { api, qs } from '../api.js';
import { html, setHTML, ic, on, $, badge, avatar, empty, errorState, openModal, confirmDialog, busy, run, toast, copyText, safetyBadge, cap, ago, debounce } from '../ui.js';
import { store, refresh } from '../store.js';
import { go } from '../router.js';

const sevCls = { high: 'b-danger', medium: 'b-warn', low: '' };
const providerBadge = (m) => (m.provider === 'anthropic' ? html`<span class="badge b-primary">${ic('sparkles', 'icon-sm')} AI (Claude)</span>` : html`<span class="badge" data-tip="Fixed template, not AI">${ic('file', 'icon-sm')} Template draft</span>`);

export async function mount(root) {
  const f = { status: 'pending', campaign: '', validation: '', channel: '' };
  let items = [], other = 0, campaigns = [], selId = null, checked = new Set(), editing = false, destroyed = false;
  campaigns = await api.get('/campaigns').catch(() => []);

  setHTML(root, html`<div class="page-head"><div><h1>Review queue</h1><p>Nothing sends until you approve it. Messages that fail the safety check are blocked from approval and sending until you edit or regenerate them.</p></div>
      <div class="actions"><button type="button" class="btn" data-act="new-draft">${ic('plus', 'icon-sm')} New draft</button></div></div>
    <div class="toolbar"><div class="tabs" role="group" aria-label="Queue status"><button type="button" class="tab" data-status="pending" aria-selected="true">Needs review <span class="count" id="c-pending"></span></button><button type="button" class="tab" data-status="approved" aria-selected="false">Approved, not sent <span class="count" id="c-approved"></span></button></div>
      <select class="select" id="q-camp" aria-label="Filter by campaign"><option value="">All campaigns</option>${campaigns.map((c) => html`<option value="${c.id}">${c.name}</option>`)}</select>
      <select class="select" id="q-val" aria-label="Filter by safety result"><option value="">Any safety result</option><option value="PASS">Pass</option><option value="FAIL">Fail</option></select>
      <select class="select" id="q-ch" aria-label="Filter by channel"><option value="">Email and LinkedIn</option><option value="email">Email</option><option value="linkedin">LinkedIn</option><option value="walkin">Walk-in scripts</option><option value="phone">Phone scripts</option></select></div>
    <div id="qmain"></div><div id="bulk"></div>`);
  const main = $('#qmain', root);

  async function load(keepSel) {
    const p = (status) => qs({ status, campaign: f.campaign, validation: f.validation, channel: f.channel });
    try {
      const [cur, oth] = await Promise.all([api.get('/queue' + p(f.status)), api.get('/queue' + p(f.status === 'pending' ? 'approved' : 'pending'))]);
      items = cur; other = oth.length;
      $('#c-' + f.status, root).textContent = items.length; $('#c-' + (f.status === 'pending' ? 'approved' : 'pending'), root).textContent = other;
      checked = new Set([...checked].filter((id) => items.some((m) => m.id === id)));
      if (!keepSel || !items.some((m) => m.id === selId)) selId = items[0] ? items[0].id : null;
      editing = false; draw();
    } catch (e) { setHTML(main, errorState(e.message)); }
  }
  const sel = () => items.find((m) => m.id === selId);

  function listHtml() {
    return html`<div class="card"><div class="card-head"><label class="row"><input type="checkbox" id="chk-all" aria-label="Select all in list" ${items.length && items.every((m) => checked.has(m.id)) ? 'checked' : ''}> <span class="muted">${items.length} message${items.length === 1 ? '' : 's'}</span></label></div>
      <div class="qlist" role="group" aria-label="Messages">${items.map((m) => html`<div class="qrow ${m.id === selId ? 'is-active' : ''}"><input type="checkbox" data-chk="${m.id}" aria-label="Select message to ${m.lead ? m.lead.name : 'lead'}" ${checked.has(m.id) ? 'checked' : ''}><button type="button" class="qitem" aria-current="${String(m.id === selId)}" data-pick="${m.id}">${avatar(m.lead ? m.lead.name : '?', 'sm')}<span class="qmeta"><span class="row between"><b class="truncate">${m.lead ? m.lead.name : 'Unknown lead'}</b>${m.validation_result === 'FAIL' ? html`<span class="badge b-danger">Fail</span>` : ''}</span>
        <span class="muted">${{ linkedin: 'LinkedIn', walkin: 'Walk-in script', phone: 'Phone script' }[m.channel] || 'Email'}${m.step_no > 1 ? ' - step ' + m.step_no : ''}${m.subject ? ' - ' + m.subject : ''}</span><span class="qsnip">${m.body}</span></span></button></div>`)}</div></div>`;
  }
  function paneHtml(m) {
    const fail = m.validation_result === 'FAIL';
    const issues = Array.isArray(m.issues) ? m.issues : [];
    const email = m.channel === 'email';
    return html`<div class="col gap-3"><div class="row-wrap"><div class="grow"><h2 class="truncate"><a href="#/leads/${m.lead_id}">${m.lead ? m.lead.name : 'Lead'}</a></h2><p class="muted truncate">${m.lead ? [m.lead.job_title, m.lead.company].filter(Boolean).join(' at ') : ''}</p></div>
        ${providerBadge(m)} ${badge(m.channel)} ${m.step_no ? html`<span class="badge">Step ${m.step_no}</span>` : ''} ${m.send_status && m.send_status !== 'none' ? badge(m.send_status) : ''}</div>
      ${editing ? html`<div class="card card-pad col gap-3">${email ? html`<div class="field"><label for="ed-sub">Subject</label><input class="input" id="ed-sub" maxlength="300" value="${m.subject || ''}"></div>` : ''}<div class="field"><label for="ed-body">${email ? 'Body' : 'Message'}</label><textarea class="textarea" id="ed-body" rows="10" maxlength="5000">${m.body}</textarea><span class="hint">Saving re-runs the safety check and resets approval to pending.</span></div>
          <div class="row"><button type="button" class="btn btn-primary btn-sm" data-act="save-edit">Save and re-check</button><button type="button" class="btn btn-sm" data-act="cancel-edit">Cancel</button></div></div>`
        : html`<div class="mail">${email ? html`<dl class="mail-head"><dt>To</dt><dd>${m.lead && m.lead.email ? m.lead.email : html`<span class="badge b-warn">No email on this lead</span>`}</dd><dt>Subject</dt><dd><b>${m.subject}</b></dd></dl>` : html`<dl class="mail-head"><dt>To</dt><dd>${m.lead ? m.lead.name : ''} on LinkedIn (you send this yourself)</dd></dl>`}<div class="mail-body">${m.body}</div>
          ${email ? html`<div class="mail-foot">Sent emails automatically end with your physical address and an unsubscribe link.</div>` : ''}</div>`}
      <section class="safety ${fail ? 'fail' : 'pass'}" aria-label="Safety check"><div class="row between">${safetyBadge(m.validation_result)}<span class="muted">Automated safety check</span></div>
        <p>${m.explanation || (fail ? 'This message was blocked.' : 'No issues found.')}</p>
        ${issues.length ? html`<ul>${issues.map((i) => html`<li><span class="badge ${sevCls[i.severity] || ''}">${i.severity}</span> <b>${cap(i.category)}</b>${i.match ? html`: <code class="mono">${i.match}</code>` : ''}</li>`)}</ul>` : ''}
        ${m.suggestion ? html`<p><b>Suggestion:</b> ${m.suggestion}</p>` : ''}
        <div class="row-wrap"><button type="button" class="btn btn-sm" data-act="validate">${ic('refresh', 'icon-sm')} Re-check</button><button type="button" class="btn btn-sm" data-act="regenerate">${ic('sparkles', 'icon-sm')} Regenerate</button></div></section>
      ${m.send_status === 'queued' && email ? html`<div class="banner warn">${ic('alert')}<div class="grow"><b>This email is marked as sending.</b> If it has been stuck for a while, the send probably crashed or timed out. Resetting lets you send again, but if your provider already delivered it the lead will receive a duplicate. Check your provider's logs first.<div class="mt-2"><button type="button" class="btn btn-sm" data-act="reset-send">Reset stuck send</button></div></div></div>` : ''}
      ${m.error ? html`<div class="banner danger">${ic('alert')}<div>Last send attempt failed: ${m.error}</div></div>` : ''}
      <div class="row-wrap">${f.status === 'pending' ? html`<button type="button" class="btn btn-primary" data-act="approve" ${fail ? 'disabled' : ''} ${fail ? html`data-tip="Safety FAIL: edit or regenerate first"` : ''}>${ic('check', 'icon-sm')} Approve <span class="kbd">A</span></button><button type="button" class="btn" data-act="edit">${ic('edit', 'icon-sm')} Edit <span class="kbd">E</span></button><button type="button" class="btn btn-danger" data-act="reject">${ic('x', 'icon-sm')} Reject <span class="kbd">R</span></button>`
        : email ? html`<button type="button" class="btn btn-primary" data-act="send" ${fail ? 'disabled' : ''}>${ic('send', 'icon-sm')} Send now</button><button type="button" class="btn btn-danger" data-act="reject">Reject</button>` : html`<button type="button" class="btn" data-act="copy">${ic('copy', 'icon-sm')} Copy message</button><button type="button" class="btn" data-act="mark-sent">${ic('check', 'icon-sm')} ${m.channel === 'linkedin' ? 'I sent it on LinkedIn' : 'I did this'}</button><button type="button" class="btn btn-danger" data-act="reject">Reject</button>`}</div>
      ${f.status === 'approved' && email ? html`<p class="muted">${store.status && store.status.provider === 'resend' ? 'Sends through your email provider now, after re-checking safety, suppression and your daily limit.' : 'No email provider is connected: you will get a ready-to-send mail app link and a copy button. Nothing counts as sent until you confirm.'}</p>` : ''}</div>`;
  }
  function draw() {
    if (!items.length) {
      const anyFilter = f.campaign || f.validation || f.channel;
      setHTML(main, html`<div class="card">${f.status === 'pending' ? empty({ icon: 'shield', title: anyFilter ? 'Nothing matches these filters' : 'Inbox zero', text: anyFilter ? 'Clear a filter to see more.' : other ? `Nothing needs review. ${other} approved message${other === 1 ? ' is' : 's are'} waiting to send.` : 'No drafts are waiting. Enrol leads in a campaign and generate drafts, or write a one-off draft.', actions: other && !anyFilter ? [{ label: 'View approved', act: 'to-approved', primary: true }] : [{ label: 'Go to campaigns', href: '#/campaigns', primary: true }, { label: 'New draft', act: 'new-draft' }] })
        : empty({ icon: 'send', title: 'Nothing approved is waiting', text: 'Approve drafts in the review tab and they appear here, ready to send.', actions: [{ label: 'Review drafts', act: 'to-pending', primary: true }] })}</div>`);
      setHTML($('#bulk', root), html``); return;
    }
    setHTML(main, html`<div class="queue"><div>${listHtml()}</div><div class="qpane card card-pad" id="pane">${paneHtml(sel())}</div></div>`);
    drawBulk();
  }
  function drawBulk() {
    setHTML($('#bulk', root), checked.size && f.status === 'pending' ? html`<div class="bulkbar" role="region" aria-label="Bulk actions"><b>${checked.size} selected</b><button type="button" class="btn btn-sm" data-act="bulk-approve">${ic('check', 'icon-sm')} Approve selected</button><button type="button" class="btn btn-sm btn-icon" data-act="bulk-clear" aria-label="Clear selection">${ic('x', 'icon-sm')}</button></div>` : html``);
  }
  const advance = () => { const i = items.findIndex((m) => m.id === selId); const next = items[i + 1] || items[i - 1]; selId = next ? next.id : null; };

  async function act(a, btn) {
    const m = sel(); if (!m && !['new-draft', 'to-approved', 'to-pending', 'bulk-approve', 'bulk-clear'].includes(a)) return;
    switch (a) {
      case 'approve': return busy(btn, async () => { await api.post(`/messages/${m.id}/approve`); toast('Approved'); advance(); await load(true); refresh(); });
      case 'reject': if (await confirmDialog('Reject this message?', 'It will be removed from the queue. You can generate a new one.', { confirmText: 'Reject', danger: true })) return busy(btn, async () => { await api.post(`/messages/${m.id}/reject`); toast('Rejected'); advance(); await load(true); refresh(); }); return undefined;
      case 'edit': editing = true; draw(); $('#ed-body', root).focus(); return undefined;
      case 'cancel-edit': editing = false; draw(); return undefined;
      case 'save-edit': return busy(btn, async () => {
        const body = { body: $('#ed-body', root).value.trim() }; if (m.channel === 'email') body.subject = $('#ed-sub', root).value.trim();
        const row = await api.put('/messages/' + m.id, body); toast(row.validation_result === 'PASS' ? 'Saved. Safety check passed; approve when ready.' : 'Saved, but it still fails the safety check.', row.validation_result === 'PASS' ? 'ok' : 'info'); await load(true);
      });
      case 'validate': return busy(btn, async () => { const row = await api.post(`/messages/${m.id}/validate`); toast(`Safety: ${row.validation_result}`); await load(true); });
      case 'regenerate': return busy(btn, async () => { await api.post(`/messages/${m.id}/regenerate`); toast('Regenerated'); await load(true); });
      case 'send': return busy(btn, () => sendFlow(m));
      case 'reset-send': if (await confirmDialog('Reset this stuck send?', 'Only do this if the email was not actually delivered. If your provider already sent it, sending again will email the lead a second time.', { confirmText: 'Reset', danger: true })) return busy(btn, async () => { await api.post(`/messages/${m.id}/reset-send`); toast('Send reset. You can send it again.'); await load(true); }); return undefined;
      case 'copy': { const ok = await copyText(m.body); toast(ok ? 'Copied.' : 'Could not copy automatically; select the text and copy it.', ok ? 'ok' : 'err'); return undefined; }
      case 'mark-sent': return busy(btn, async () => { await api.post(`/messages/${m.id}/mark-sent`); toast('Marked as sent'); advance(); await load(true); refresh(); });
      case 'new-draft': return newDraft();
      case 'to-approved': f.status = 'approved'; setTab(); return load();
      case 'to-pending': f.status = 'pending'; setTab(); return load();
      case 'bulk-approve': return busy(btn, async () => {
        const r = await api.post('/messages/approve-bulk', { ids: [...checked] });
        toast(`${r.approved.length} approved${r.skipped.length ? `, ${r.skipped.length} skipped (${[...new Set(r.skipped.map((s) => cap(s.reason)))].join(', ')})` : ''}`, r.approved.length ? 'ok' : 'info');
        checked.clear(); await load(false); refresh();
      });
      case 'bulk-clear': checked.clear(); draw(); return undefined;
      default: return undefined;
    }
  }
  const setTab = () => root.querySelectorAll('[data-status]').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.status === f.status)));

  // Real send when a provider exists; otherwise returns mailto + copy text which the user confirms manually.
  async function sendFlow(m) {
    let r;
    try { r = await api.post(`/messages/${m.id}/send`); } catch (e) {
      const code = e.code || (e.data && e.data.details && e.data.details.code);
      const hint = code === 'profile_incomplete' ? ' Open Settings to finish your sender profile.' : code === 'daily_limit' ? ' Your daily limit is reached; try again tomorrow or raise it in Settings.' : '';
      toast(e.message + hint, 'err'); if (code === 'profile_incomplete') setTimeout(() => go('settings'), 900); await load(true); return;
    }
    if (r.mode === 'resend') { toast('Email sent'); advance(); await load(true); refresh(); return; }
    const mm = openModal({ title: 'Send from your mail app', size: 'lg', body: html`<div class="banner info mb-3">${ic('info')}<div>No email provider is connected, so Reachwise has <b>not</b> sent this. Open it in your mail app (or copy it), send it yourself, then confirm below so it is recorded.</div></div>
        <div class="mail"><dl class="mail-head"><dt>To</dt><dd>${r.to}</dd><dt>Subject</dt><dd><b>${r.subject}</b></dd></dl><div class="mail-body">${r.body || r.copyText}</div></div>`,
      footer: html`<button type="button" class="btn" data-x>Close</button><button type="button" class="btn" id="mm-copy">${ic('copy', 'icon-sm')} Copy</button><a class="btn btn-primary" id="mm-open" href="${r.mailto}">${ic('external', 'icon-sm')} Open in mail app</a><button type="button" class="btn btn-ok" id="mm-done">${ic('check', 'icon-sm')} I sent it</button>` });
    mm.el.querySelector('#mm-copy').addEventListener('click', async () => toast((await copyText(r.copyText || r.body)) ? 'Copied' : 'Copy failed', 'ok'));
    mm.el.querySelector('#mm-done').addEventListener('click', (e) => busy(e.currentTarget, async () => { await api.post(`/messages/${m.id}/mark-sent`); toast('Recorded as sent'); mm.close(); advance(); await load(true); refresh(); }));
  }

  function newDraft() {
    let leads = [];
    const m = openModal({ title: 'New one-off draft', size: 'sm', body: html`<div class="col gap-3"><div class="field"><label for="nd-q">Find a lead</label><input class="input" id="nd-q" type="search" placeholder="Search by name, company or email"></div><div class="field"><label for="nd-lead">Lead</label><select class="select" id="nd-lead"></select></div>
        <div class="field"><label for="nd-ch">Channel</label><select class="select" id="nd-ch"><option value="email">Email</option><option value="linkedin">LinkedIn (copy-ready draft)</option></select></div>
        <div class="field"><label for="nd-ctx">What is the message about? (optional)</label><textarea class="input" id="nd-ctx" rows="2" maxlength="500" placeholder="e.g. Thank them for a great session"></textarea></div></div>`,
      footer: html`<button type="button" class="btn" data-x>Cancel</button><button type="button" class="btn btn-primary" id="nd-go">${ic('sparkles', 'icon-sm')} Generate</button>` });
    const fill = async () => { leads = await api.get('/leads' + qs({ q: m.el.querySelector('#nd-q').value.trim(), page: 1, page_size: 50, sort: 'name' })).catch(() => []); setHTML(m.el.querySelector('#nd-lead'), html`${leads.length ? leads.map((l) => html`<option value="${l.id}">${l.name}${l.company ? ' (' + l.company + ')' : ''}</option>`) : html`<option value="">No leads found</option>`}`); };
    m.el.querySelector('#nd-q').addEventListener('input', debounce(fill, 250)); fill();
    m.el.querySelector('#nd-go').addEventListener('click', (e) => busy(e.currentTarget, async () => {
      const id = m.el.querySelector('#nd-lead').value; if (!id) throw new Error('Choose a lead first');
      const row = await api.post('/messages/generate', { lead_id: id, channel: m.el.querySelector('#nd-ch').value, context: m.el.querySelector('#nd-ctx').value.trim() || undefined });
      toast('Draft created'); m.close(); f.status = 'pending'; setTab(); selId = row.id; await load(true); refresh();
    }));
  }

  on(root, 'click', '[data-act]', (e, b) => act(b.dataset.act, b));
  on(root, 'click', '[data-status]', (e, b) => { f.status = b.dataset.status; setTab(); checked.clear(); load(); });
  on(root, 'click', '[data-pick]', (e, b) => { if (e.target.matches('input')) return; selId = b.dataset.pick; editing = false; draw(); $(`[data-pick="${selId}"]`, root).focus({ preventScroll: true }); if (window.matchMedia('(max-width: 1100px)').matches) $('#pane', root).scrollIntoView({ block: 'start', behavior: 'smooth' }); });
  root.addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'q-camp') { f.campaign = t.value; load(); } else if (t.id === 'q-val') { f.validation = t.value; load(); } else if (t.id === 'q-ch') { f.channel = t.value; load(); }
    else if (t.id === 'chk-all') { items.forEach((m) => (t.checked ? checked.add(m.id) : checked.delete(m.id))); draw(); }
    else if (t.dataset.chk) { t.checked ? checked.add(t.dataset.chk) : checked.delete(t.dataset.chk); drawBulk(); }
  });
  // Shortcuts: j/k move, a approve, e edit, r reject (ignored while typing or when a dialog is open)
  const keys = (e) => {
    if (destroyed || e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || document.querySelector('.modal-wrap,.drawer,.cmdk-wrap')) return;
    const i = items.findIndex((m) => m.id === selId);
    if (e.key === 'j' && items[i + 1]) { selId = items[i + 1].id; draw(); } else if (e.key === 'k' && items[i - 1]) { selId = items[i - 1].id; draw(); }
    else if (f.status === 'pending' && sel()) {
      const m = sel();
      if (e.key === 'a' && m.validation_result === 'PASS') act('approve', $('[data-act="approve"]', root)); else if (e.key === 'e') act('edit'); else if (e.key === 'r') act('reject', $('[data-act="reject"]', root));
    }
  };
  document.addEventListener('keydown', keys);
  await load();
  return { destroy() { destroyed = true; document.removeEventListener('keydown', keys); } };
}
