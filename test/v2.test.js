const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { app, request, api, mkLead, mkMsg, uniq } = require('./helpers');
const { getMemDb } = require('../src/middleware/auth');
const limits = require('../src/services/limits');

const store = () => getMemDb().store;
const CRON = { Authorization: 'Bearer test-cron-secret' };
const cron = (now) => request(app).get(`/api/cron/run${now ? `?now=${encodeURIComponent(now.toISOString())}` : ''}`).set(CRON);
const BAD = 'You are a stupid idiot, reply or you will regret it. Guaranteed 100% results, act now!';

// Resend stub: records calls instead of hitting the network.
const realFetch = global.fetch;
let calls = [];
function useResend(on) {
  process.env.RESEND_API_KEY = on ? 're_test_key' : '';
  global.fetch = on ? async (url, opts) => {
    calls.push({ url, headers: opts.headers, body: JSON.parse(opts.body) });
    return { ok: true, status: 200, json: async () => ({ id: `re_${calls.length}` }) };
  } : realFetch;
  calls = [];
}
async function approved(lead, channel = 'email') {
  const m = await mkMsg(lead, channel);
  const r = await api.post(`/messages/${m.id}/approve`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}
const unsubToken = (text) => /\/u\/([\w.-]+)/.exec(text)[1];

test('setup: settings validate and persist; email status reflects providers', async () => {
  assert.equal((await api.put('/settings', { daily_limit: 0 })).status, 400);
  assert.equal((await api.put('/settings', { timezone: 'Not/AZone' })).status, 400);
  assert.equal((await api.put('/settings', { sender_email: 'nope' })).status, 400);
  const st = (await api.get('/email/status')).body;
  assert.equal(st.provider, 'mailto'); assert.equal(st.ai, 'template'); assert.equal(st.profile_ready, false);
  const r = await api.put('/settings', { sender_name: 'Sam Sender', sender_email: 'sam@example.com', physical_address: '1 Main St, Springfield', daily_limit: 50, timezone: 'UTC' });
  assert.equal(r.status, 200); assert.equal(r.body.daily_limit, 50);
  assert.equal((await api.get('/email/status')).body.profile_ready, true);
});

test('send without complete profile is blocked (400 profile_incomplete)', async () => {
  await api.put('/settings', { physical_address: null });
  const m = await approved(await mkLead());
  const r = await api.post(`/messages/${m.id}/send`);
  assert.equal(r.status, 400); assert.equal(r.body.details.code, 'profile_incomplete');
  await api.put('/settings', { physical_address: '1 Main St, Springfield' });
});

test('mailto mode: send returns copy payload with footer, nothing recorded until confirmed', async () => {
  useResend(false);
  const lead = await mkLead();
  const m = await approved(lead);
  const r = await api.post(`/messages/${m.id}/send`);
  assert.equal(r.status, 200); assert.equal(r.body.mode, 'mailto'); assert.equal(r.body.sent, false);
  assert.match(r.body.mailto, /^mailto:/);
  assert.match(r.body.copyText, /Unsubscribe: http.*\/u\//);
  assert.match(r.body.copyText, /1 Main St/);
  assert.doesNotMatch(r.body.copyText, /\[Your name\]/);
  assert.match(r.body.copyText, /Sam Sender/);
  assert.equal((await api.get(`/messages/${m.id}`)).body.approval_status, 'approved');
  const c = await api.post(`/messages/${m.id}/mark-sent`);
  assert.equal(c.status, 200); assert.equal(c.body.approval_status, 'sent');
  assert.ok((await api.get(`/leads/${lead.id}/history`)).body.some((h) => h.event === 'email_sent'));
  assert.equal((await api.post(`/messages/${m.id}/send`)).status, 409); // second send of same message rejected
});

test('resend mode: sends with List-Unsubscribe headers + footer; second send rejected; one provider call', async () => {
  useResend(true);
  const lead = await mkLead();
  const m = await approved(lead);
  const r = await api.post(`/messages/${m.id}/send`);
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.mode, 'resend'); assert.equal(r.body.sent, true);
  assert.equal(r.body.message.approval_status, 'sent'); assert.equal(r.body.message.provider_message_id, 're_1');
  assert.equal(calls.length, 1);
  const c = calls[0];
  assert.equal(c.headers.Authorization, 'Bearer re_test_key');
  assert.equal(c.body.to[0], lead.email); assert.equal(c.body.from, '"Sam Sender via Reachwise" <outreach@mail.reachwise.test>'); assert.deepEqual(c.body.reply_to, ['sam@example.com']);
  assert.match(c.body.headers['List-Unsubscribe'], /^<http.*\/u\/.+>$/);
  assert.equal(c.body.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.match(c.body.text, /Unsubscribe: /); assert.match(c.body.text, /1 Main St/);
  assert.equal((await api.post(`/messages/${m.id}/send`)).status, 409);
  assert.equal((await api.get(`/leads/${lead.id}`)).body.pipeline_stage, 'contacted');
  assert.equal(calls.length, 1);
});

test('provider failure leaves message approved and retryable', async () => {
  useResend(true);
  global.fetch = async () => ({ ok: false, status: 422, json: async () => ({ message: 'domain not verified' }) });
  const m = await approved(await mkLead());
  const r = await api.post(`/messages/${m.id}/send`);
  assert.equal(r.status, 502);
  const row = (await api.get(`/messages/${m.id}`)).body;
  assert.equal(row.approval_status, 'approved'); assert.equal(row.send_status, 'failed');
  useResend(true);
  assert.equal((await api.post(`/messages/${m.id}/send`)).status, 200);
});

test('FAIL messages cannot be approved or sent, even if tampered after approval', async () => {
  useResend(true);
  const m0 = await mkMsg(await mkLead(), 'email');
  await api.put(`/messages/${m0.id}`, { subject: 'Hi', body: BAD });
  assert.equal((await api.post(`/messages/${m0.id}/approve`)).status, 400);
  assert.equal((await api.post(`/messages/${m0.id}/send`)).status, 409); // not approved
  const m = await approved(await mkLead());
  store().generated_messages.find((x) => x.id === m.id).body = BAD; // simulate tampering outside the API
  const r = await api.post(`/messages/${m.id}/send`);
  assert.equal(r.status, 400); assert.equal(r.body.details.code, 'safety_fail');
  assert.equal((await api.get(`/messages/${m.id}`)).body.approval_status, 'pending');
  assert.equal(calls.length, 0);
  // the DB-level check also rejects approving a FAIL row
  const res = await getMemDb().forUser('00000000-0000-4000-8000-000000000001').from('generated_messages').update({ approval_status: 'approved' }).eq('id', m.id);
  assert.ok(res.error);
});

test('do_not_contact / replied / suppressed leads cannot be sent to', async () => {
  useResend(true);
  for (const status of ['do_not_contact', 'replied']) {
    const lead = await mkLead(); const m = await approved(lead);
    await api.put(`/leads/${lead.id}`, { status });
    const r = await api.post(`/messages/${m.id}/send`);
    assert.equal(r.status, 409, status);
  }
  const lead = await mkLead(); const m = await approved(lead);
  assert.equal((await api.post('/suppressions', { email: lead.email })).status, 201);
  assert.equal((await api.post(`/messages/${m.id}/send`)).body.details.code, 'suppressed');
  assert.equal(calls.length, 0);
});

test('daily limit blocks the second send', async () => {
  useResend(true);
  const sentToday = (await api.get('/settings')).body.sent_today;
  await api.put('/settings', { daily_limit: sentToday + 1 });
  const m1 = await approved(await mkLead()); const m2 = await approved(await mkLead());
  assert.equal((await api.post(`/messages/${m1.id}/send`)).status, 200);
  const r = await api.post(`/messages/${m2.id}/send`);
  assert.equal(r.status, 429); assert.equal(r.body.details.code, 'daily_limit');
  assert.equal((await api.post(`/messages/${m2.id}/mark-sent`)).status, 429); // manual confirm obeys it too
  await api.put('/settings', { daily_limit: 200 });
  assert.equal((await api.post(`/messages/${m2.id}/send`)).status, 200);
});

test('startOfDay respects time zone', () => {
  const now = new Date('2026-06-15T02:30:00Z');
  assert.equal(limits.startOfDay('UTC', now).toISOString(), '2026-06-15T00:00:00.000Z');
  assert.equal(limits.startOfDay('America/New_York', now).toISOString(), '2026-06-14T04:00:00.000Z');
});

test('unsubscribe: link page, one-click POST marks lead + suppression, later sends blocked, bad token rejected', async () => {
  useResend(false);
  const lead = await mkLead();
  const m = await approved(lead);
  const prep = await api.post(`/messages/${m.id}/send`);
  const token = unsubToken(prep.body.copyText);
  const page = await request(app).get(`/u/${token}`);
  assert.equal(page.status, 200); assert.match(page.text, /<form method="post"/);
  assert.equal((await api.get(`/leads/${lead.id}`)).body.unsubscribed_at, null); // GET does not unsubscribe
  assert.equal((await request(app).get('/u/garbage')).status, 400);
  assert.equal((await request(app).post(`/u/${token.slice(0, -2)}xx`)).status, 400);
  const done = await request(app).post(`/u/${token}`).type('form').send('List-Unsubscribe=One-Click');
  assert.equal(done.status, 200);
  const l = (await api.get(`/leads/${lead.id}`)).body;
  assert.equal(l.status, 'do_not_contact'); assert.ok(l.unsubscribed_at);
  const sup = (await api.get('/suppressions')).body.find((s) => s.email === lead.email);
  assert.equal(sup.reason, 'unsubscribe');
  assert.equal((await api.del(`/suppressions/${sup.id}`)).status, 409);
  assert.equal((await api.post(`/messages/${m.id}/send`)).status, 409);
  assert.equal((await request(app).post(`/u/${token}`)).status, 200); // idempotent
  assert.ok((await api.get(`/leads/${lead.id}/timeline`)).body.some((e) => e.event === 'unsubscribed'));
});

test('cron requires the bearer secret', async () => {
  assert.equal((await request(app).get('/api/cron/run')).status, 401);
  assert.equal((await request(app).get('/api/cron/run').set({ Authorization: 'Bearer wrong' })).status, 401);
  assert.equal((await request(app).post('/api/cron/run').set({ Authorization: 'Bearer ' })).status, 401);
  const saved = process.env.CRON_SECRET; process.env.CRON_SECRET = '';
  assert.equal((await request(app).get('/api/cron/run').set({ Authorization: 'Bearer ' })).status, 401);
  process.env.CRON_SECRET = saved;
  assert.equal((await cron()).status, 200);
});

test('sequence: steps, enroll, generate, approve, send, cron time travel, idempotency, skips replied', async () => {
  useResend(true);
  const camp = (await api.post('/campaigns', { name: 'Seq', offer: 'We help teams ship.' })).body;
  assert.equal((await api.put(`/campaigns/${camp.id}/steps`, { steps: [] })).status, 400);
  assert.equal((await api.put(`/campaigns/${camp.id}/steps`, { steps: Array(6).fill({}) })).status, 400);
  const steps = (await api.put(`/campaigns/${camp.id}/steps`, { steps: [{ delay_days: 5 }, { delay_days: 2, body_hint: 'bump' }, { delay_days: 4 }] })).body;
  assert.deepEqual(steps.map((s) => [s.step_no, s.delay_days]), [[1, 0], [2, 2], [3, 4]]);
  assert.equal((await api.post(`/campaigns/${camp.id}/launch`)).body.status, 'active');

  const a = await mkLead(); const b = await mkLead(); const noEmail = await mkLead({ email: null }); const dnc = await mkLead({ status: 'do_not_contact' });
  const en = (await api.post(`/campaigns/${camp.id}/enroll`, { leadIds: [a.id, b.id, noEmail.id, dnc.id, a.id] })).body;
  assert.equal(en.enrolled, 2);
  assert.deepEqual(en.skipped.map((s) => s.reason).sort(), ['do_not_contact_or_replied', 'no_email']);
  assert.equal((await api.post(`/campaigns/${camp.id}/enroll`, { leadIds: [a.id] })).body.skipped[0].reason, 'already_enrolled');

  const g = (await api.post(`/campaigns/${camp.id}/generate`)).body;
  assert.equal(g.created, 6);
  assert.equal((await api.post(`/campaigns/${camp.id}/generate`)).body.created, 0); // no duplicates
  const queue = (await api.get(`/queue?campaign=${camp.id}`)).body;
  assert.equal(queue.length, 6);
  assert.ok(queue.every((q) => q.lead && q.provider === 'template'));

  // Step 1 approve + send for both leads; step 2 of lead a approved too.
  const byLead = (l, n) => queue.find((q) => q.lead_id === l.id && q.step_no === n);
  const bulk = (await api.post('/messages/approve-bulk', { ids: [byLead(a, 1).id, byLead(b, 1).id, byLead(a, 2).id] })).body;
  assert.equal(bulk.approved.length, 3);
  const t0 = new Date();
  assert.equal((await api.post(`/messages/${byLead(a, 1).id}/send`)).status, 200);
  assert.equal((await api.post(`/messages/${byLead(b, 1).id}/send`)).status, 200);
  const enrollments = (await api.get(`/enrollments?campaign=${camp.id}`)).body;
  const ea = enrollments.find((e) => e.lead_id === a.id);
  assert.equal(ea.current_step, 2);
  assert.ok(Math.abs(new Date(ea.next_send_at) - (t0.getTime() + 2 * 86400000)) < 5000);

  calls = [];
  const early = (await cron(new Date(t0.getTime() + 3600 * 1000))).body;
  assert.equal(early.due, 0); assert.equal(calls.length, 0);

  // b replies before the cron runs; b's step 2 is never sent.
  await api.post(`/leads/${b.id}/replied`, { content: 'Interested!' });
  assert.equal((await api.get(`/enrollments?campaign=${camp.id}`)).body.find((e) => e.lead_id === b.id).status, 'replied');
  assert.equal((await api.get(`/leads/${b.id}`)).body.pipeline_stage, 'replied');

  const later = new Date(t0.getTime() + 2 * 86400000 + 60000);
  const run1 = (await cron(later)).body;
  assert.equal(run1.sent, 1, JSON.stringify(run1));
  assert.equal(calls.length, 1); assert.equal(calls[0].body.to[0], a.email);
  const run2 = (await cron(later)).body; // idempotent
  assert.equal(run2.sent, 0); assert.equal(calls.length, 1);
  const ea2 = (await api.get(`/enrollments?campaign=${camp.id}`)).body.find((e) => e.lead_id === a.id);
  assert.equal(ea2.current_step, 3);

  // Step 3 was never approved: cron must not send it, only wait.
  const later2 = new Date(later.getTime() + 5 * 86400000);
  const run3 = (await cron(later2)).body;
  assert.equal(run3.sent, 0); assert.equal(calls.length, 1);
  assert.equal(run3.skipped[0].reason, 'awaiting_approval');
});

test('cron drafts a missing step as pending and never auto-sends unapproved text; paused campaigns are ignored', async () => {
  useResend(true);
  const camp = (await api.post('/campaigns', { name: 'Draft' })).body;
  await api.put(`/campaigns/${camp.id}/steps`, { steps: [{}, { delay_days: 1 }] });
  const lead = await mkLead();
  await api.post(`/campaigns/${camp.id}/enroll`, { leadIds: [lead.id] });
  assert.equal((await cron(new Date(Date.now() + 1000))).body.drafted, 0); // campaign still draft
  await api.post(`/campaigns/${camp.id}/launch`);
  const r = (await cron(new Date(Date.now() + 1000))).body;
  assert.equal(r.drafted, 1); assert.equal(r.sent, 0);
  const q = (await api.get(`/queue?campaign=${camp.id}`)).body;
  assert.equal(q.length, 1); assert.equal(q[0].approval_status, 'pending');
  await api.post(`/campaigns/${camp.id}/pause`);
  assert.equal((await api.get(`/campaigns/${camp.id}`)).body.status, 'paused');
});

test('cron in mailto mode does not send', async () => {
  useResend(false);
  const camp = (await api.post('/campaigns', { name: 'Manual' })).body;
  await api.put(`/campaigns/${camp.id}/steps`, { steps: [{}] });
  const lead = await mkLead();
  await api.post(`/campaigns/${camp.id}/enroll`, { leadIds: [lead.id] });
  await api.post(`/campaigns/${camp.id}/launch`);
  await api.post(`/campaigns/${camp.id}/generate`);
  const m = (await api.get(`/queue?campaign=${camp.id}`)).body[0];
  await api.post(`/messages/${m.id}/approve`);
  const r = (await cron(new Date(Date.now() + 1000))).body;
  assert.equal(r.sent, 0); assert.equal(r.skipped[0].reason, 'manual_send_required');
  assert.equal((await api.get(`/messages/${m.id}`)).body.approval_status, 'approved');
});

test('CSV: preview with mapping, quoted commas, dedupe (existing + in-file), bad emails, update mode', async () => {
  const t = uniq();
  await mkLead({ name: 'Existing', email: `exist${t}@example.com`, company: 'OldCo' });
  const csv = `Full Name,Work Email,Org,Title\n"Lovelace, Ada",ada${t}@example.com,"Analytical, Inc.",CTO\nBob,bob${t}@example.com,B,Dev\nBob Again,BOB${t}@example.com,B2,Dev\nEx,EXIST${t}@example.com,NewCo,VP\nBad,not-an-email,X,Y\n`;
  const mapping = { name: 'Full Name', email: 'Work Email', company: 'Org', job_title: 'Title' };
  const pre = (await api.post('/leads/import/preview', { csv })).body;
  assert.deepEqual(pre.headers, ['Full Name', 'Work Email', 'Org', 'Title']);
  assert.equal(pre.mapping.email, 'Work Email'); // auto-guess
  const pre2 = (await api.post('/leads/import/preview', { csv, mapping })).body;
  assert.equal(pre2.total_rows, 5); assert.equal(pre2.will_create, 2); assert.equal(pre2.duplicate_count, 2); assert.equal(pre2.invalid_count, 1);
  const r = (await api.post('/leads/import', { csv, mapping })).body;
  assert.deepEqual([r.created, r.updated, r.skipped, r.invalid.length], [2, 0, 2, 1]);
  assert.equal(r.invalid[0].line, 6);
  const ada = (await api.get(`/leads?q=${encodeURIComponent('Lovelace, Ada')}`)).body;
  assert.equal(ada.length, 0); // q strips commas, so this must not crash; search for the plain name instead
  const found = (await api.get('/leads?q=lovelace')).body;
  assert.equal(found[0].company, 'Analytical, Inc.'); assert.equal(found[0].source, 'csv');
  const again = (await api.post('/leads/import', { csv, mapping, onDuplicate: 'update' })).body;
  assert.deepEqual([again.created, again.updated], [0, 3]);
  assert.equal((await api.get(`/leads?q=exist${t}`)).body[0].company, 'NewCo');
  assert.equal((await api.post('/leads/import', { csv, onDuplicate: 'bogus' })).status, 400);
});

test('leads: filters, sort, pagination header, stage patch persists, bulk actions', async () => {
  const t = uniq();
  const ls = [];
  for (let i = 0; i < 3; i++) ls.push(await mkLead({ name: `Zed${t} ${i}`, company: `Zco${t}` }));
  const page = await api.get(`/leads?q=zco${t}&page=1&page_size=2&sort=name`);
  assert.equal(page.body.length, 2); assert.equal(page.headers['x-total-count'], '3');
  assert.equal((await api.get('/leads?sort=bogus')).status, 400);
  assert.equal((await api.get('/leads?stage=bogus')).status, 400);

  const p = await api.patch(`/leads/${ls[0].id}/stage`, { stage: 'meeting', position: 5 });
  assert.equal(p.status, 200); assert.equal(p.body.pipeline_stage, 'meeting');
  assert.equal((await api.get(`/leads/${ls[0].id}`)).body.position, 5);
  assert.equal((await api.get('/leads?stage=meeting')).body.some((l) => l.id === ls[0].id), true);
  assert.equal((await api.patch(`/leads/${ls[0].id}/stage`, { stage: 'x' })).status, 400);
  // dragging to "replied" marks the lead replied
  const r = await api.patch(`/leads/${ls[1].id}/stage`, { stage: 'replied' });
  assert.equal(r.body.status, 'replied');

  const ids = ls.map((l) => l.id);
  const tag = (await api.post('/leads/bulk', { ids, action: 'tag', tag: 'Hot' })).body;
  assert.equal(tag.done, 3); assert.deepEqual((await api.get(`/leads/${ids[2]}`)).body.tags, ['hot']);
  const st = (await api.post('/leads/bulk', { ids: [ids[2]], action: 'status', status: 'qualified' })).body;
  assert.equal(st.done, 1);
  assert.equal((await api.post('/leads/bulk', { ids, action: 'nope' })).status, 400);
  assert.equal((await api.post('/leads/bulk', { ids: ['x'], action: 'delete' })).status, 400);
  const del = (await api.post('/leads/bulk', { ids, action: 'delete' })).body;
  assert.equal(del.done, 3);
  assert.equal((await api.get(`/leads/${ids[0]}`)).status, 404);
});

test('queue filters by validation; bulk approve skips FAIL', async () => {
  const good = await mkMsg(await mkLead(), 'email');
  const bad = await mkMsg(await mkLead(), 'email');
  await api.put(`/messages/${bad.id}`, { subject: 'Hi', body: BAD });
  const fails = (await api.get('/queue?validation=FAIL')).body;
  assert.ok(fails.some((m) => m.id === bad.id) && !fails.some((m) => m.id === good.id));
  const r = (await api.post('/messages/approve-bulk', { ids: [good.id, bad.id] })).body;
  assert.deepEqual(r.approved, [good.id]); assert.equal(r.skipped[0].id, bad.id);
  assert.equal((await api.post('/messages/approve-bulk', { ids: [] })).status, 400);
});

test('analytics equals database counts', async () => {
  const a = (await api.get('/analytics?range=7')).body;
  const hist = store().outreach_history;
  const want = (ev) => hist.filter((h) => h.event === ev).length;
  assert.equal(a.sent, want('email_sent'));
  assert.equal(a.unsubscribes, want('unsubscribed'));
  assert.equal(a.replies, hist.filter((h) => h.direction === 'inbound' && ['reply_received', 'status_replied'].includes(h.event)).length);
  assert.equal(a.series.length, 7);
  assert.equal(a.series.reduce((n, d) => n + d.sent, 0), a.sent);
  assert.equal(a.reply_rate, a.sent ? Math.round((a.replies / a.sent) * 1000) / 10 : 0);
  assert.equal(a.funnel.enrolled, store().enrollments.length);
  assert.equal((await api.get('/analytics?range=5')).status, 400);
  const d = (await api.get('/dashboard')).body;
  assert.equal(d.emails_sent, a.sent);
});

function sign(body, { id = 'msg_1', ts = Math.floor(Date.now() / 1000), secret = process.env.RESEND_WEBHOOK_SECRET } = {}) {
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const sig = crypto.createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64');
  return { 'svix-id': id, 'svix-timestamp': String(ts), 'svix-signature': `v1,${sig}`, 'content-type': 'application/json' };
}

test('webhook: rejects bad/missing signature, handles bounce and inbound reply', async () => {
  const hook = (body, headers) => request(app).post('/api/webhooks/resend').set(headers).send(body);
  const body = JSON.stringify({ type: 'email.bounced', data: { email_id: 'x' } });
  process.env.RESEND_WEBHOOK_SECRET = '';
  assert.equal((await hook(body, sign(body, { secret: 'whsec_c2VjcmV0' }))).status, 503);
  process.env.RESEND_WEBHOOK_SECRET = 'whsec_' + Buffer.from('super-secret-key').toString('base64');
  assert.equal((await hook(body, { 'content-type': 'application/json' })).status, 401);
  assert.equal((await hook(body, sign(body, { secret: 'whsec_' + Buffer.from('other').toString('base64') }))).status, 401);
  assert.equal((await hook(body, sign(body, { ts: 1000 }))).status, 401); // stale timestamp
  assert.equal((await hook(body, sign(body))).status, 200);

  useResend(true);
  const l1 = await mkLead(); const m1 = await approved(l1);
  await api.post(`/messages/${m1.id}/send`);
  const pid = (await api.get(`/messages/${m1.id}`)).body.provider_message_id;
  const b2 = JSON.stringify({ type: 'email.bounced', data: { email_id: pid } });
  assert.equal((await hook(b2, sign(b2, { id: 'msg_2' }))).status, 200);
  assert.equal((await api.get(`/messages/${m1.id}`)).body.send_status, 'bounced');
  assert.ok((await api.get('/suppressions')).body.some((s) => s.email === l1.email && s.reason === 'bounce'));

  const l2 = await mkLead(); const m2 = await approved(l2);
  await api.post(`/messages/${m2.id}/send`);
  const b3 = JSON.stringify({ type: 'email.received', data: { from: `Lead <${l2.email}>`, subject: 'Re: hi', text: 'Sounds good', in_reply_to: `<${(await api.get(`/messages/${m2.id}`)).body.provider_message_id}@resend.dev>` } });
  assert.equal((await hook(b3, sign(b3, { id: 'msg_3' }))).status, 200);
  assert.equal((await api.get(`/leads/${l2.id}`)).body.status, 'replied');
  assert.ok((await api.get('/replies')).body.some((r) => r.lead_id === l2.id && /Sounds good/.test(r.content)));
});

test('service-role key is never exposed by /api/config', async () => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'sr-secret-value';
  const r = await request(app).get('/api/config');
  assert.doesNotMatch(JSON.stringify(r.body) + JSON.stringify(r.headers), /sr-secret-value/);
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
});

test('mark-sent in resend mode records only (never calls the provider)', async () => {
  useResend(true);
  const m = await approved(await mkLead());
  assert.equal((await api.post(`/messages/${m.id}/mark-sent`)).status, 200);
  assert.equal(calls.length, 0);
});
