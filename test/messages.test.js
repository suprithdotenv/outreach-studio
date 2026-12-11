const { test } = require('node:test');
const assert = require('node:assert');
const { api, mkLead, mkMsg, sendMsg } = require('./helpers');

test('generate is labeled template without API key; no invented facts; email has subject', async () => {
  const lead = await mkLead({ name: 'Grace Hopper', company: 'Navy', job_title: 'Admiral' });
  const m = await mkMsg(lead, 'email');
  assert.equal(m.provider, 'template');
  assert.equal(m.approval_status, 'pending');
  assert.ok(m.subject);
  assert.equal(m.validation_result, 'PASS');
  assert.doesNotMatch(m.body, /I (saw|read|noticed|loved)|congrat|we (met|spoke)/i);
  const li = await mkMsg(await mkLead(), 'linkedin');
  assert.equal(li.subject, null);
});

test('duplicate generate lead+channel returns 409; other channel ok; reject allows regenerate', async () => {
  const lead = await mkLead();
  const m = await mkMsg(lead, 'linkedin');
  assert.equal((await api.post('/messages/generate', { lead_id: lead.id, channel: 'linkedin' })).status, 409);
  assert.equal((await api.post('/messages/generate', { lead_id: lead.id, channel: 'email' })).status, 201);
  assert.equal((await api.post(`/messages/${m.id}/reject`)).status, 200);
  assert.equal((await api.post('/messages/generate', { lead_id: lead.id, channel: 'linkedin' })).status, 201);
});

const BAD = 'You are a stupid idiot, reply or you will regret it. Guaranteed 100% results, act now!';

test('safety: FAIL on abusive/threat/misleading, PASS on clean', async () => {
  const lead = await mkLead();
  const m = await mkMsg(lead);
  const bad = await api.put(`/messages/${m.id}`, { body: BAD });
  assert.equal(bad.status, 200);
  assert.equal(bad.body.validation_result, 'FAIL');
  assert.equal(bad.body.severity, 'high');
  assert.ok(bad.body.issues.length >= 2);
  const ok = await api.put(`/messages/${m.id}`, { body: 'Hi Ada, would you be open to a short chat? Happy to drop it if not relevant.' });
  assert.equal(ok.body.validation_result, 'PASS');
});

test('FAIL message cannot be approved (400) and stays pending', async () => {
  const m = await mkMsg(await mkLead());
  await api.put(`/messages/${m.id}`, { body: BAD });
  const r = await api.post(`/messages/${m.id}/approve`);
  assert.equal(r.status, 400);
  assert.equal((await api.get(`/messages/${m.id}`)).body.approval_status, 'pending');
});

test('unapproved message cannot be marked sent; approved can; sent is final', async () => {
  const lead = await mkLead();
  const m = await mkMsg(lead);
  assert.equal((await api.post(`/messages/${m.id}/mark-sent`)).status, 409);
  assert.equal((await api.post(`/messages/${m.id}/approve`)).status, 200);
  const s = await api.post(`/messages/${m.id}/mark-sent`);
  assert.equal(s.status, 200); assert.equal(s.body.approval_status, 'sent'); assert.ok(s.body.sent_at);
  assert.equal((await api.post(`/messages/${m.id}/mark-sent`)).status, 409);
  assert.equal((await api.put(`/messages/${m.id}`, { body: 'x y z' })).status, 409);
  const hist = (await api.get(`/leads/${lead.id}/history`)).body;
  assert.ok(hist.some((h) => h.event === 'message_sent'));
  assert.equal((await api.get(`/leads/${lead.id}`)).body.status, 'contacted');
});

test('editing an approved message revalidates and resets to pending', async () => {
  const m = await mkMsg(await mkLead());
  await api.post(`/messages/${m.id}/approve`);
  const e = await api.put(`/messages/${m.id}`, { body: 'Hello, a different clean note. Let me know if not relevant.' });
  assert.equal(e.body.approval_status, 'pending');
  assert.equal((await api.post(`/messages/${m.id}/mark-sent`)).status, 409);
});

test('approve requires an email subject on edit (400)', async () => {
  const m = await mkMsg(await mkLead(), 'email');
  assert.equal((await api.put(`/messages/${m.id}`, { body: 'only body' })).status, 400);
});

test('do_not_contact and replied block generation, approval and send', async () => {
  for (const status of ['do_not_contact', 'replied']) {
    const lead = await mkLead();
    const m = await mkMsg(lead);
    await api.post(`/messages/${m.id}/approve`);
    await api.put(`/leads/${lead.id}`, { status });
    assert.equal((await api.post(`/messages/${m.id}/mark-sent`)).status, 409, status);
    assert.equal((await api.post('/messages/generate', { lead_id: lead.id, channel: 'email' })).status, 409, status);
  }
  const lead = await mkLead();
  const m = await mkMsg(lead);
  await api.put(`/leads/${lead.id}`, { status: 'do_not_contact' });
  assert.equal((await api.post(`/messages/${m.id}/approve`)).status, 409);
});

test('follow-ups: created after send, none for do_not_contact/replied, none before send', async () => {
  const lead = await mkLead();
  assert.equal((await api.post('/followups/generate', { lead_id: lead.id })).status, 409);
  await sendMsg(lead);
  const f = await api.post('/followups/generate', { lead_id: lead.id });
  assert.equal(f.status, 201);
  assert.equal(f.body.status, 'pending');
  assert.equal(f.body.provider, 'template');
  assert.equal((await api.post('/followups/generate', { lead_id: lead.id })).status, 409); // already pending
  // marking lead do_not_contact skips pending follow-up
  await api.put(`/leads/${lead.id}`, { status: 'do_not_contact' });
  const list = (await api.get('/followups')).body.filter((x) => x.lead_id === lead.id);
  assert.ok(list.every((x) => x.status === 'skipped'));
  assert.equal((await api.post(`/followups/${f.body.id}/mark-sent`)).status, 409);

  for (const status of ['do_not_contact', 'replied']) {
    const l = await mkLead(); await sendMsg(l);
    await api.put(`/leads/${l.id}`, { status });
    assert.equal((await api.post('/followups/generate', { lead_id: l.id })).status, 409, status);
  }
});

test('follow-up mark-sent logs history; skip works', async () => {
  const lead = await mkLead(); await sendMsg(lead);
  const f = (await api.post('/followups/generate', { lead_id: lead.id })).body;
  assert.equal((await api.post(`/followups/${f.id}/mark-sent`)).status, 200);
  assert.ok((await api.get(`/leads/${lead.id}/history`)).body.some((h) => h.event === 'follow_up_sent'));
  const l2 = await mkLead(); await sendMsg(l2);
  const f2 = (await api.post('/followups/generate', { lead_id: l2.id })).body;
  assert.equal((await api.post(`/followups/${f2.id}/skip`)).body.status, 'skipped');
});

test('atomicity finding: approve/mark-sent are read-then-write (concurrent calls)', async () => {
  const m = await mkMsg(await mkLead());
  const rs = await Promise.all([api.post(`/messages/${m.id}/approve`), api.post(`/messages/${m.id}/approve`)]);
  const codes = rs.map((r) => r.status).sort();
  // Atomic behaviour would be [200, 409]. Record what happens.
  console.log('concurrent approve statuses:', codes);
  assert.ok(codes.includes(200));
});
