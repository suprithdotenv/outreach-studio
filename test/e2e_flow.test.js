// End-to-end story on the in-memory db: CSV -> campaign -> enroll -> draft -> approve -> send (mock Resend)
// -> cron after delay -> reply / unsubscribe stop the sequence -> guards (FAIL, daily limit, DNC, cron auth).
const { test } = require('node:test');
const assert = require('node:assert');
const { app, request, api, uniq } = require('./helpers');

const CRON = { Authorization: 'Bearer test-cron-secret' };
const cron = (now) => request(app).get(`/api/cron/run?now=${encodeURIComponent(now.toISOString())}`).set(CRON);
const BAD = 'You are a stupid idiot, reply or you will regret it. Guaranteed 100% results, act now!';
const realFetch = global.fetch;
let calls = [];
function mockResend() {
  process.env.RESEND_API_KEY = 're_e2e';
  global.fetch = async (url, opts) => { calls.push(JSON.parse(opts.body)); return { ok: true, status: 200, json: async () => ({ id: `e2e_${calls.length}_${Date.now()}` }) }; };
  calls = [];
}
test.after(() => { global.fetch = realFetch; process.env.RESEND_API_KEY = ''; });

test('e2e: full outreach flow with guards', async () => {
  const t = uniq();
  assert.equal(process.env.ANTHROPIC_API_KEY, '');
  mockResend();
  assert.equal((await api.put('/settings', { sender_name: 'Eve E2E', sender_email: 'eve@example.com', physical_address: '9 Test Rd, Testville', daily_limit: 100, timezone: 'UTC' })).status, 200);

  // 1. CSV import
  const csv = `Name,Email,Company\n"Doe, Jane",jane${t}@example.com,"Acme, Inc"\nRep ${t},rep${t}@example.com,B\nUnsub ${t},unsub${t}@example.com,C\nDnc ${t},dnc${t}@example.com,D\nBad,nope,E\n`;
  const imp = (await api.post('/leads/import', { csv })).body;
  assert.equal(imp.created, 4); assert.equal(imp.invalid.length, 1);
  const find = async (q) => (await api.get(`/leads?q=${q}`)).body[0];
  const jane = await find(`jane${t}`), rep = await find(`rep${t}`), unsub = await find(`unsub${t}@`), dnc = await find(`dnc${t}@`);
  assert.equal(jane.company, 'Acme, Inc');
  await api.put(`/leads/${dnc.id}`, { status: 'do_not_contact' });

  // 2. campaign with 3 steps
  const camp = (await api.post('/campaigns', { name: 'E2E', offer: 'We help teams ship faster.' })).body;
  const steps = (await api.put(`/campaigns/${camp.id}/steps`, { steps: [{}, { delay_days: 3 }, { delay_days: 5 }] })).body;
  assert.equal(steps.length, 3);
  await api.post(`/campaigns/${camp.id}/launch`);

  // 3. enroll (DNC skipped), generate
  const en = (await api.post(`/campaigns/${camp.id}/enroll`, { leadIds: [jane.id, rep.id, unsub.id, dnc.id] })).body;
  assert.equal(en.enrolled, 3); assert.equal(en.skipped[0].reason, 'do_not_contact_or_replied');
  assert.equal((await api.post(`/campaigns/${camp.id}/generate`)).body.created, 9);
  const q = (await api.get(`/queue?campaign=${camp.id}`)).body;
  const m = (l, n) => q.find((x) => x.lead_id === l.id && x.step_no === n);
  assert.ok(q.every((x) => x.provider === 'template'));

  // 4. FAIL message cannot be approved or sent
  await api.put(`/messages/${m(unsub, 3).id}`, { subject: 'Hi', body: BAD });
  assert.equal((await api.post(`/messages/${m(unsub, 3).id}/approve`)).status, 400);
  assert.equal((await api.post(`/messages/${m(unsub, 3).id}/send`)).status, 409);

  // 5. approve + send step 1 for the 3 leads; step 2 for jane, rep, unsub
  const ids = [jane, rep, unsub].flatMap((l) => [m(l, 1).id, m(l, 2).id]);
  assert.equal((await api.post('/messages/approve-bulk', { ids })).body.approved.length, 6);
  const t0 = new Date();
  for (const l of [jane, rep, unsub]) assert.equal((await api.post(`/messages/${m(l, 1).id}/send`)).status, 200, l.email);
  assert.equal(calls.length, 3);
  assert.ok(calls.every((c) => c.headers['List-Unsubscribe']));
  assert.equal((await api.post(`/messages/${m(jane, 1).id}/send`)).status, 409); // duplicate send

  const tokenFor = (l) => /\/u\/([\w.-]+)/.exec(calls.find((c) => c.to[0] === l.email).text)[1];
  const unsubTok = tokenFor(unsub);

  // 6. cron: nothing before the delay
  calls.length = 0;
  assert.equal((await cron(new Date(t0.getTime() + 86400000))).body.sent, 0);
  assert.equal(calls.length, 0);

  // 7. reply stops rep; unsubscribe link stops unsub and suppresses
  await api.post(`/leads/${rep.id}/replied`, { content: 'yes please' });
  assert.equal((await request(app).get('/u/badtoken')).status, 400);
  assert.equal((await request(app).post(`/u/${unsubTok}`).type('form').send('List-Unsubscribe=One-Click')).status, 200);
  assert.equal((await api.get(`/leads/${unsub.id}`)).body.status, 'do_not_contact');
  assert.ok((await api.get('/suppressions')).body.some((s) => s.email === unsub.email));
  const enr = (await api.get(`/enrollments?campaign=${camp.id}`)).body;
  assert.notEqual(enr.find((e) => e.lead_id === rep.id).status, 'active');
  assert.notEqual(enr.find((e) => e.lead_id === unsub.id).status, 'active');

  // 8. after the delay only jane gets step 2
  const later = new Date(t0.getTime() + 3 * 86400000 + 60000);
  const run = (await cron(later)).body;
  assert.equal(run.sent, 1, JSON.stringify(run));
  assert.equal(calls.length, 1); assert.equal(calls[0].to[0], jane.email);
  assert.equal((await cron(later)).body.sent, 0); // idempotent
  assert.equal((await api.post(`/messages/${m(unsub, 2).id}/send`)).status, 409); // unsubscribed lead blocked
  assert.equal((await api.post(`/messages/${m(rep, 2).id}/send`)).status, 409); // replied lead blocked

  // 9. DNC lead: cannot be sent to, enrolled, or revived by a stage move
  const dm = (await api.post('/messages/generate', { lead_id: dnc.id, channel: 'email' }));
  assert.ok(dm.status >= 400, 'generate for DNC must be refused');
  const moved = await api.patch(`/leads/${dnc.id}/stage`, { stage: 'contacted' });
  assert.equal((await api.get(`/leads/${dnc.id}`)).body.status, 'do_not_contact', 'stage move must not lift DNC ' + moved.status);
  assert.equal((await api.post(`/campaigns/${camp.id}/enroll`, { leadIds: [dnc.id] })).body.enrolled, 0);

  // 10. daily limit enforced (including the cron path)
  const sentToday = (await api.get('/settings')).body.sent_today;
  await api.put('/settings', { daily_limit: sentToday + 1 });
  const l1 = (await api.post('/leads', { name: 'L1', email: `l1${t}@example.com` })).body;
  const l2 = (await api.post('/leads', { name: 'L2', email: `l2${t}@example.com` })).body;
  const mk = async (l) => { const g = (await api.post('/messages/generate', { lead_id: l.id, channel: 'email' })).body; assert.equal((await api.post(`/messages/${g.id}/approve`)).status, 200); return g; };
  const g1 = await mk(l1), g2 = await mk(l2);
  assert.equal((await api.post(`/messages/${g1.id}/send`)).status, 200);
  const lim = await api.post(`/messages/${g2.id}/send`);
  assert.equal(lim.status, 429); assert.equal(lim.body.details.code, 'daily_limit');
  await api.put('/settings', { daily_limit: 100 });
});

test('e2e: cron auth and config secrecy', async () => {
  assert.equal((await request(app).get('/api/cron/run')).status, 401);
  const saved = process.env.CRON_SECRET; process.env.CRON_SECRET = '';
  assert.equal((await request(app).get('/api/cron/run')).status, 401); // unset secret must not open the endpoint
  process.env.CRON_SECRET = saved;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'sr-e2e-secret';
  const r = await request(app).get('/api/config');
  assert.equal(r.status, 200);
  assert.doesNotMatch(JSON.stringify(r.body) + JSON.stringify(r.headers), /sr-e2e-secret|service/i);
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
});
