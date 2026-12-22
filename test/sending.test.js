const test = require('node:test');
const assert = require('node:assert/strict');
process.env.RESEARCH_MOCK = '1'; process.env.GMAIL_MOCK = '1';
const { as, uniq } = require('./helpers');
const worker = require('../src/services/research/worker');
const gmail = require('../src/services/email/gmail');
const crypto = require('../src/services/crypto');
const sequencer = require('../src/services/sequencer');
const { getMemDb } = require('../src/middleware/auth');

async function connect(u) {
  const c = await u.get('/email/gmail/connect'); assert.equal(c.status, 200);
  const url = new URL(c.body.url);
  const cb = await u.get(`/email/gmail/callback?code=mock-code&state=${encodeURIComponent(url.searchParams.get('state'))}`);
  assert.equal(cb.status, 302); assert.match(cb.headers.location, /gmail=connected/);
}
async function setup(realCompany = true) {
  const u = as('s' + uniq()); const ev = (await u.post('/events', {})).body.event;
  await u.patch(`/events/${ev.id}`, { name: 'CodeSprint', city: 'Bangalore', target_amount: 30000, audience: { size: 300 }, offer: ['logo on banner'] });
  assert.equal((await u.put('/settings', { sender_name: 'Asha Rao', physical_address: '1 College Rd, Bangalore', sender_email: 'asha@club.test' })).status, 200);
  await u.post(`/events/${ev.id}/discover`, { count: 4 }); await worker.drain();
  const p = (await u.get(`/events/${ev.id}/prospects`)).body.find((r) => r.routes.some((x) => x.type === 'email'));
  if (realCompany) getMemDb().store.companies.find((c) => c.id === p.company_id).source = 'research';
  const email = p.routes.find((x) => x.type === 'email').value;
  await u.post(`/events/${ev.id}/prospects/${p.id}/use-email`, { email });
  return { u, ev, p, email };
}
const approveAndSend = async (u, ev, p) => {
  const m = (await u.post(`/events/${ev.id}/prospects/${p.id}/pitch`, {})).body.message; await u.post(`/messages/${m.id}/approve`);
  return { m, r: await u.post(`/messages/${m.id}/send`) };
};

test('gmail oauth: state is signed and bound to the user; token is stored encrypted; disconnect works', async () => {
  const u = as('g' + uniq());
  assert.equal((await u.get('/email/status')).body.gmail.configured, true);
  const evil = await u.get(`/email/gmail/callback?code=mock-code&state=${encodeURIComponent(crypto.signState({ u: 'x' }).replace(/(.)$/, (c) => (c === 'A' ? 'B' : 'A')))}`);
  assert.match(evil.headers.location, /gmail=invalid/);
  await connect(u);
  const st = (await u.get('/email/status')).body; assert.equal(st.provider, 'gmail'); assert.equal(st.gmail.address, 'organiser@gmail.mock');
  const uid = (await u.get('/orgs/me')).body.user_id;
  const row = getMemDb().store.email_accounts.find((a) => a.address === 'organiser@gmail.mock' && a.user_id === uid);
  assert.ok(row.token_enc && !row.token_enc.includes('mock-refresh-token')); assert.equal(crypto.decrypt(row.token_enc), 'mock-refresh-token');
  assert.equal((await u.del('/email/gmail')).status, 204);
  assert.equal((await u.get('/email/status')).body.provider, 'mailto');
});

test('send through Gmail with attachment, unsubscribe footer and headers; all guards still apply', async () => {
  const { u, ev, p } = await setup(); await connect(u);
  const m0 = (await u.post(`/events/${ev.id}/prospects/${p.id}/pitch`, {})).body.message;
  const doc = (await u.post(`/events/${ev.id}/documents`, { kind: 'one_pager' })).body;
  await u.put(`/messages/${m0.id}/attachments`, { doc_ids: [doc.id] }); await u.post(`/messages/${m0.id}/approve`);
  gmail.outbox.length = 0;
  const r = await u.post(`/messages/${m0.id}/send`); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.mode, 'gmail');
  const sent = gmail.outbox[0]; assert.match(sent.from, /Asha Rao <organiser@gmail.mock>/); assert.equal(sent.attachments.length, 1); assert.equal(sent.attachments[0].content.slice(0, 5).toString(), '%PDF-');
  assert.match(sent.text, /Unsubscribe: /); assert.match(sent.text, /1 College Rd/); assert.ok(sent.headers['List-Unsubscribe']);
  const lead = (await u.get(`/events/${ev.id}/prospects`)).body.find((x) => x.id === p.id); assert.equal(lead.deal_stage, 'contacted');
  assert.equal((await u.post(`/messages/${m0.id}/send`)).status, 409); // never twice
  const raw = gmail.mime({ from: 'a <a@b.c>', to: 'x@y.z', subject: 'S', text: 'hello', attachments: [{ filename: 'f.pdf', content: Buffer.from('%PDF-1') }] });
  assert.match(raw, /multipart\/mixed/); assert.match(raw, /filename="f.pdf"/);
});

test('demo sponsors never get real mail; suppression and unapproved are blocked', async () => {
  const { u, ev, p, email } = await setup(false); await connect(u);
  const { r } = await approveAndSend(u, ev, p);
  assert.equal(r.status, 409); assert.equal(r.body.details.code, 'demo_data');
  getMemDb().store.companies.find((c) => c.id === p.company_id).source = 'research';
  assert.equal((await u.post('/suppressions', { email, reason: 'do_not_contact' })).status < 300, true);
  const again = await u.post(`/messages/${(await u.get(`/events/${ev.id}/pitches`)).body[0].id}/send`);
  assert.equal(again.status, 409); assert.ok(['suppressed', 'lead_blocked'].includes(again.body.details.code));
});

test('follow-ups: scheduled after the first email, drafted pending by cron, stopped by a reply', async () => {
  const { u, ev, p } = await setup(); await connect(u);
  assert.equal((await u.post(`/events/${ev.id}/prospects/${p.id}/follow-up`, {})).status, 409); // not sent yet
  const { r } = await approveAndSend(u, ev, p); assert.equal(r.status, 200);
  assert.equal((await u.post(`/events/${ev.id}/prospects/${p.id}/follow-up`, { delays: [99] })).status, 400);
  const f = await u.post(`/events/${ev.id}/prospects/${p.id}/follow-up`, { delays: [4, 9] }); assert.equal(f.status, 201);
  assert.equal((await u.post(`/events/${ev.id}/prospects/${p.id}/follow-up`, {})).status, 409);
  const admin = getMemDb().admin();
  const early = await sequencer.runCron(admin, { now: new Date() }); assert.equal(early.due, 0); // too soon
  const day5 = new Date(Date.now() + 5 * 86400000);
  const c1 = await sequencer.runCron(admin, { now: day5 }); assert.equal(c1.drafted, 1);
  const drafts = (await u.get('/messages?status=pending')).body.filter((m) => m.step_no === 2); assert.equal(drafts.length, 1); // pending: never auto-sent
  const stats = await u.post(`/leads/${p.id}/replied`, {}); assert.ok(stats.status < 300);
  const c2 = await sequencer.runCron(admin, { now: new Date(Date.now() + 12 * 86400000) });
  assert.equal(c2.sent, 0);
  const lead = (await u.get(`/events/${ev.id}/prospects`)).body.find((x) => x.id === p.id); assert.equal(lead.deal_stage, 'replied');
  assert.equal(getMemDb().store.enrollments.find((e) => e.lead_id === p.id).status, 'replied');
});
