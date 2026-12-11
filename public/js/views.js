const Views = {};
const LEAD_STATUSES = ['new', 'qualified', 'unqualified', 'contacted', 'replied', 'do_not_contact'];
const input = (name, label, val, attrs = '') => `<label>${esc(label)}<input name="${name}" value="${esc(val)}" ${attrs}></label>`;
const formData = (form) => Object.fromEntries([...new FormData(form).entries()].map(([k, v]) => [k, v]));
const providerLabel = (p) => (p === 'anthropic' ? 'AI (Claude)' : 'Template (not AI)');
// Delegated click handler: buttons carry data-act and data-id.
function onAct(el, handlers) {
  el.onclick = async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || !handlers[b.dataset.act]) return;
    b.disabled = true;
    try { await handlers[b.dataset.act](b.dataset.id, b); } finally { b.disabled = false; }
  };
}

/* ---------------- Dashboard ---------------- */
Views.dashboard = async (el) => {
  const d = await api.get('/dashboard');
  const cards = [
    ['Total leads', d.leads], ['Qualified leads', d.qualified], ['Messages generated', d.messages_generated],
    ['Approved (awaiting send)', d.approved], ['Sent', d.sent], ['Follow-ups pending', d.followups_pending],
  ];
  el.innerHTML = `<h1>Dashboard</h1><div class="stats">${cards.map(([l, n]) =>
    `<div class="card stat"><div class="stat-n">${esc(n)}</div><div class="muted">${esc(l)}</div></div>`).join('')}</div>
    <p class="muted">Counts are live from your data. This app records sends; it never sends messages itself.</p>`;
};

/* ---------------- Audience ---------------- */
function campaignForm(c = {}) {
  return `<form class="form" id="cform">
    ${input('name', 'Audience name', c.name, 'required maxlength="200"')}
    ${input('industry', 'Industry', c.industry)}
    ${input('company_type', 'Company type', c.company_type)}
    ${input('job_title', 'Job title', c.job_title)}
    ${input('location', 'Location', c.location)}
    <label>Audience description (ICP)<textarea name="icp_description" rows="3" maxlength="2000">${esc(c.icp_description)}</textarea></label>
    <label>Offer / value proposition (used in messages)<textarea name="offer" rows="2" maxlength="1000">${esc(c.offer)}</textarea></label>
    <button class="btn btn-primary" type="submit">Save</button></form>`;
}
Views.audience = async (el) => {
  const list = await api.get('/campaigns');
  el.innerHTML = `<div class="head"><h1>Audience (ICP)</h1><button class="btn btn-primary" data-act="new">New audience</button></div>
    <p class="muted">Define who you want to reach. Leads are scored against these fields (keyword match). Leads come from manual entry or CSV import; there is no LinkedIn search.</p>
    ${list.length ? list.map((c) => `<div class="card"><div class="head"><h3>${esc(c.name)}</h3>
      <div class="head-actions"><button class="btn" data-act="score" data-id="${esc(c.id)}">Score all leads</button>
      <button class="btn" data-act="edit" data-id="${esc(c.id)}">Edit</button>
      <button class="btn btn-danger" data-act="del" data-id="${esc(c.id)}">Delete</button></div></div>
      <dl class="kv"><dt>Industry</dt><dd>${esc(c.industry) || '-'}</dd><dt>Company type</dt><dd>${esc(c.company_type) || '-'}</dd>
      <dt>Job title</dt><dd>${esc(c.job_title) || '-'}</dd><dt>Location</dt><dd>${esc(c.location) || '-'}</dd>
      <dt>Description</dt><dd>${esc(c.icp_description) || '-'}</dd><dt>Offer</dt><dd>${esc(c.offer) || '-'}</dd></dl></div>`).join('')
      : '<div class="card empty"><strong>No audiences yet</strong>Click "New audience" to describe who you want to reach, then add leads and score them.</div>'}`;
  const form = (c) => {
    const body = openModal(c ? 'Edit audience' : 'New audience', campaignForm(c || {}));
    body.querySelector('form').onsubmit = async (e) => {
      e.preventDefault();
      const ok = await run(() => (c ? api.put('/campaigns/' + c.id, formData(e.target)) : api.post('/campaigns', formData(e.target))), 'Saved');
      if (ok) { closeModal(); rerender(); }
    };
  };
  onAct(el, {
    new: () => form(null),
    edit: (id) => form(list.find((c) => c.id === id)),
    del: async (id) => { if (confirm('Delete this audience? Leads are kept.') && await run(() => api.del('/campaigns/' + id), 'Deleted') !== undefined) rerender(); },
    score: async (id) => { const r = await run(() => api.post('/leads/score-all', { campaign_id: id })); if (r) toast(`Scored ${r.scored} leads`); },
  });
};

/* ---------------- Leads ---------------- */
Views.leads = async (el) => {
  const [leads, campaigns] = await Promise.all([api.get('/leads'), api.get('/campaigns')]);
  const camp = (sel) => `<label>Audience<select name="campaign_id"><option value="">None</option>${campaigns.map((c) =>
    `<option value="${esc(c.id)}" ${c.id === sel ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>`;
  el.innerHTML = `<div class="head"><h1>Leads</h1><div class="head-actions">
      <button class="btn" data-act="import">Import CSV</button>
      <button class="btn" data-act="scoreall">Score all</button>
      <button class="btn btn-primary" data-act="new">Add lead</button></div></div>
    <div class="toolbar"><label>Search<input id="q" type="search" placeholder="Name, company, title or email"></label>
      <label>Status<select id="sf"><option value="">All statuses</option>
      ${LEAD_STATUSES.map((s) => `<option value="${s}">${esc(s.replace(/_/g, ' '))}</option>`).join('')}</select></label></div>
    <div class="table-wrap"><table><thead><tr><th>Name</th><th>Company</th><th>Title</th><th class="num">Score</th><th>Status</th><th>Actions</th></tr></thead>
    <tbody id="rows"></tbody></table></div>`;
  const draw = () => {
    const q = el.querySelector('#q').value.toLowerCase(); const sf = el.querySelector('#sf').value;
    const rows = leads.filter((l) => (!sf || l.status === sf) && (!q || [l.name, l.company, l.job_title, l.email].join(' ').toLowerCase().includes(q)));
    el.querySelector('#rows').innerHTML = rows.length ? rows.map((l) => `<tr>
      <td>${esc(l.name)}<div class="muted small">${esc(l.email)}</div></td><td>${esc(l.company)}</td><td>${esc(l.job_title)}</td>
      <td class="num">${esc(l.lead_score)}</td><td>${badge(l.status)}</td>
      <td class="actions"><button class="btn" data-act="edit" data-id="${esc(l.id)}">Edit</button>
      <button class="btn" data-act="score" data-id="${esc(l.id)}">Score</button>
      <button class="btn" data-act="gen-linkedin" data-id="${esc(l.id)}">LinkedIn msg</button>
      <button class="btn" data-act="gen-email" data-id="${esc(l.id)}">Email msg</button>
      <button class="btn btn-danger" data-act="del" data-id="${esc(l.id)}">Delete</button></td></tr>`).join('')
      : (leads.length ? '<tr><td colspan="6" class="muted">No leads match your search or filter.</td></tr>'
        : '<tr><td colspan="6" class="empty"><strong>No leads yet</strong>Click "Add lead" or "Import CSV" to get started.</td></tr>');
  };
  el.querySelector('#q').oninput = draw; el.querySelector('#sf').onchange = draw; draw();

  const leadForm = (l) => {
    const body = openModal(l ? 'Edit lead' : 'Add lead', `<form class="form">
      ${input('name', 'Name', l && l.name, 'required maxlength="200"')}${input('email', 'Email', l && l.email, 'type="email"')}
      ${input('company', 'Company', l && l.company)}${input('job_title', 'Job title', l && l.job_title)}
      ${input('linkedin_url', 'LinkedIn URL (profile you already know)', l && l.linkedin_url, 'type="url"')}
      ${input('industry', 'Industry', l && l.industry)}${input('location', 'Location', l && l.location)}
      ${camp(l && l.campaign_id)}
      <label>Status<select name="status">${LEAD_STATUSES.map((s) => `<option value="${s}" ${(l ? l.status : 'new') === s ? 'selected' : ''}>${esc(s.replace(/_/g, ' '))}</option>`).join('')}</select></label>
      <button class="btn btn-primary" type="submit">Save</button></form>`);
    body.querySelector('form').onsubmit = async (e) => {
      e.preventDefault();
      const data = formData(e.target);
      const ok = await run(() => (l ? api.put('/leads/' + l.id, data) : api.post('/leads', data)), 'Saved');
      if (ok) { closeModal(); rerender(); }
    };
  };
  const importForm = () => {
    const body = openModal('Import leads from CSV', `<form class="form">
      <p class="muted">Header row required with a name column. Recognized: name, email, company, job_title, linkedin_url, industry, location. Max 500 rows.</p>
      <label>CSV file (optional, fills the text box below)<input type="file" name="file" accept=".csv,text/csv"></label>
      <label>CSV text<textarea name="csv" rows="8" required></textarea></label>${camp('')}
      <button class="btn btn-primary" type="submit">Import</button><div id="result" role="status"></div></form>`);
    const form = body.querySelector('form');
    form.file.onchange = () => { const f = form.file.files[0]; if (f) f.text().then((t) => { form.csv.value = t; }); };
    form.onsubmit = async (e) => {
      e.preventDefault();
      const r = await run(() => api.post('/leads/import', { csv: form.csv.value, campaign_id: form.campaign_id.value || undefined }));
      if (!r) return;
      body.querySelector('#result').innerHTML = `<p>Imported ${esc(r.imported)}, failed ${esc(r.failed)}.</p>` +
        (r.errors.length ? `<ul class="issues">${r.errors.map((x) => `<li>Line ${esc(x.line)}: ${esc(x.error)}</li>`).join('')}</ul>` : '');
      if (r.imported) toast(`Imported ${r.imported} leads`);
    };
    body.closest('.modal').querySelector('[data-close]').onclick = () => { closeModal(); rerender(); };
  };
  const gen = (channel) => async (id) => {
    const m = await run(() => api.post('/messages/generate', { lead_id: id, channel }));
    if (m) { toast('Message generated; review it in Messages'); location.hash = '#/messages'; }
  };
  onAct(el, {
    new: () => leadForm(null),
    edit: (id) => leadForm(leads.find((l) => l.id === id)),
    import: importForm,
    del: async (id) => { if (confirm('Delete this lead and its messages?') && await run(() => api.del('/leads/' + id), 'Deleted') !== undefined) rerender(); },
    score: async (id) => {
      const l = leads.find((x) => x.id === id);
      let cid = l.campaign_id;
      if (!cid && campaigns.length === 1) cid = campaigns[0].id;
      if (!cid) return toast('Assign an audience to this lead first (Edit).', true);
      const r = await run(() => api.post(`/leads/${id}/score`, { campaign_id: cid }));
      if (r) { toast(`Score ${r.score}: ${r.reasons.join(', ') || 'no ICP fields to match'}`); rerender(); }
    },
    scoreall: async () => {
      const r = await run(() => api.post('/leads/score-all', {}));
      if (r) { toast(`Scored ${r.scored}, skipped ${r.skipped} (no audience assigned)`); rerender(); }
    },
    'gen-linkedin': gen('linkedin'), 'gen-email': gen('email'),
  });
};

/* ---------------- Messages ---------------- */
function validationBlock(m) {
  const issues = Array.isArray(m.issues) ? m.issues : [];
  return `<div class="validation v-${esc(m.validation_result)}">
    <div class="v-title">${badge(m.validation_result, m.validation_result)} Safety check: ${m.validation_result === 'FAIL' ? 'failed' : 'passed'} <span class="muted">(severity: ${esc(m.severity)})</span></div>
    <div>${esc(m.explanation)}</div>
    ${issues.length ? `<ul class="issues">${issues.map((i) => `<li>${esc(i.category)} (${esc(i.severity)})${i.match ? `: "${esc(i.match)}"` : ''}</li>`).join('')}</ul>` : ''}
    ${m.suggestion ? `<div class="small"><strong>Suggested fix:</strong> ${esc(m.suggestion)}</div>` : ''}</div>`;
}
Views.messages = async (el) => {
  const filter = sessionStorage.getItem('msgFilter') || '';
  const msgs = await api.get('/messages' + (filter ? '?status=' + encodeURIComponent(filter) : ''));
  el.innerHTML = `<div class="head"><h1>Messages</h1><label class="small muted">Show
      <select id="mf"><option value="">All</option>${['pending', 'approved', 'rejected', 'sent'].map((s) => `<option value="${s}" ${s === filter ? 'selected' : ''}>${s}</option>`).join('')}</select></label></div>
    <p class="muted">Nothing is sent automatically. Approve a message, send it yourself outside this app, then click "Mark as sent" to record it.</p>
    ${msgs.length ? msgs.map((m) => `<div class="card msg ${m.validation_result === 'FAIL' ? 'is-fail' : m.validation_result === 'PASS' ? 'is-pass' : ''}">
      <div class="msg-head"><div><strong>${esc(m.lead ? m.lead.name : 'Unknown lead')}</strong>
        <span class="muted">${esc(m.lead ? m.lead.company : '')}</span></div>
        <div class="msg-meta">${badge(m.channel, 'channel')} ${badge(m.approval_status)} <span class="tag ${m.provider === 'anthropic' ? '' : 'tag-warn'}">${esc(providerLabel(m.provider))}</span></div></div>
      ${m.subject ? `<div><strong>Subject:</strong> ${esc(m.subject)}</div>` : ''}
      <pre class="body">${esc(m.body)}</pre>
      ${validationBlock(m)}
      <div class="actions">
        ${m.approval_status !== 'sent' ? `<button class="btn" data-act="edit" data-id="${esc(m.id)}">Edit</button>` : ''}
        ${m.approval_status === 'pending' ? `<button class="btn btn-primary" data-act="approve" data-id="${esc(m.id)}" ${m.validation_result === 'FAIL' ? 'disabled aria-describedby="why-' + esc(m.id) + '" title="Blocked by safety validation"' : ''}>Approve</button>
          ${m.validation_result === 'FAIL' ? `<span class="block-reason" id="why-${esc(m.id)}">Approve is blocked: safety check failed. Edit the message using the suggested fix, or regenerate.</span>` : ''}` : ''}
        ${['pending', 'approved'].includes(m.approval_status) ? `<button class="btn" data-act="reject" data-id="${esc(m.id)}">Reject</button>` : ''}
        ${m.approval_status !== 'sent' ? `<button class="btn" data-act="regen" data-id="${esc(m.id)}">Regenerate</button>` : ''}
        ${m.approval_status !== 'sent' ? `<button class="btn" data-act="validate" data-id="${esc(m.id)}">Re-validate</button>` : ''}
        ${m.approval_status === 'approved' && !(m.lead && ['do_not_contact', 'replied'].includes(m.lead.status)) ? `<button class="btn btn-primary" data-act="sent" data-id="${esc(m.id)}">Mark as sent</button>` : ''}
        ${['pending', 'approved'].includes(m.approval_status) && m.lead && ['do_not_contact', 'replied'].includes(m.lead.status) ? `<span class="block-reason">Blocked: lead is marked ${esc(m.lead.status.replace(/_/g, ' '))}.</span>` : ''}
        ${m.sent_at ? `<span class="muted small">Sent ${esc(fmtDate(m.sent_at))}</span>` : ''}
      </div></div>`).join('') : `<div class="card empty"><strong>${filter ? 'No ' + esc(filter) + ' messages' : 'No messages yet'}</strong>${filter ? 'Try a different filter.' : 'Go to Leads and click "LinkedIn msg" or "Email msg" on a lead to generate one.'}</div>`}`;
  el.querySelector('#mf').onchange = (e) => { sessionStorage.setItem('msgFilter', e.target.value); rerender(); };
  const act = (path, okMsg, confirmMsg) => async (id) => {
    if (confirmMsg && !confirm(confirmMsg)) return;
    await run(() => api.post(`/messages/${id}/${path}`), okMsg);
    rerender();
  };
  onAct(el, {
    approve: act('approve', 'Approved'),
    reject: act('reject', 'Rejected'),
    regen: act('regenerate', 'Regenerated', 'Replace the current text with a new draft?'),
    validate: act('validate', 'Validated'),
    sent: act('mark-sent', 'Recorded as sent', 'Confirm you have actually sent this message yourself.'),
    edit: (id) => {
      const m = msgs.find((x) => x.id === id);
      const body = openModal('Edit message', `<form class="form">
        ${m.channel === 'email' ? input('subject', 'Subject', m.subject, 'required maxlength="300"') : ''}
        <label>Body<textarea name="body" rows="10" required maxlength="5000">${esc(m.body)}</textarea></label>
        <p class="muted small">Saving re-runs safety validation and resets approval to pending.</p>
        <button class="btn btn-primary" type="submit">Save</button></form>`);
      body.querySelector('form').onsubmit = async (e) => {
        e.preventDefault();
        if (await run(() => api.put('/messages/' + id, formData(e.target)), 'Saved and re-validated')) { closeModal(); rerender(); }
      };
    },
  });
};

/* ---------------- Follow-ups ---------------- */
Views.followups = async (el) => {
  const [fus, leads] = await Promise.all([api.get('/followups'), api.get('/leads?status=contacted')]);
  el.innerHTML = `<div class="head"><h1>Follow-ups</h1></div>
    <div class="card"><form class="toolbar" id="gen"><label>Contacted lead<select name="lead_id" required>
      <option value="">Select a contacted lead</option>${leads.map((l) => `<option value="${esc(l.id)}">${esc(l.name)} ${l.company ? '(' + esc(l.company) + ')' : ''}</option>`).join('')}</select></label>
      <button class="btn btn-primary" type="submit">Suggest follow-up</button></form>
      <p class="muted small">Only leads you have already contacted qualify. Leads marked replied or do not contact never get follow-ups.</p></div>
    ${fus.length ? fus.map((f) => `<div class="card"><div class="head"><div><strong>${esc(f.lead ? f.lead.name : 'Unknown')}</strong>
      <span class="muted">${esc(f.lead ? f.lead.company : '')}</span></div><div>${badge(f.status)} <span class="muted small">due ${esc(fmtDate(f.due_at))}</span></div></div>
      <pre class="body">${esc(f.suggested_message)}</pre>
      <div><strong>Next action:</strong> ${esc(f.next_action)}</div>
      <details><summary>Conversation history (${f.history.length})</summary>
        ${f.history.length ? `<ul class="timeline">${f.history.map((h) => `<li><span class="muted small">${esc(fmtDate(h.created_at))} - ${esc(h.direction)} ${esc(h.event)} (${esc(h.channel)})</span><pre class="body">${esc(h.content)}</pre></li>`).join('')}</ul>` : '<p class="muted">No history.</p>'}
      </details>
      ${f.status === 'pending' ? `<div class="actions"><button class="btn btn-primary" data-act="sent" data-id="${esc(f.id)}">Mark as sent</button>
        <button class="btn" data-act="skip" data-id="${esc(f.id)}">Skip</button></div>` : ''}</div>`).join('')
      : '<div class="card empty"><strong>No follow-ups yet</strong>Mark a lead as contacted, then pick it above to get a suggested follow-up.</div>'}`;
  el.querySelector('#gen').onsubmit = async (e) => {
    e.preventDefault();
    if (await run(() => api.post('/followups/generate', { lead_id: e.target.lead_id.value }), 'Follow-up suggested')) rerender();
  };
  const act = (path, msg) => async (id) => { await run(() => api.post(`/followups/${id}/${path}`), msg); rerender(); };
  onAct(el, { sent: act('mark-sent', 'Recorded as sent'), skip: act('skip', 'Skipped') });
};
