const test = require('node:test');
const assert = require('node:assert/strict');
process.env.RESEARCH_MOCK = '1';
const { as, uniq } = require('./helpers');
const worker = require('../src/services/research/worker');
const contacts = require('../src/services/contacts');
const { getMemDb } = require('../src/middleware/auth');

test('mx check: syntax, missing domain, and unknown mailbox are labelled with lower confidence', async () => {
  assert.equal((await contacts.mxCheck('not-an-email')).status, 'invalid');
  assert.equal((await contacts.mxCheck('a@x.test', async () => { const e = new Error('x'); e.code = 'ENOTFOUND'; throw e; })).status, 'invalid');
  const ok = await contacts.mxCheck('a@x.test', async () => [{ exchange: 'mx.x.test' }]);
  assert.equal(ok.status, 'unknown'); assert.equal(ok.confidence, 'low'); assert.match(ok.detail, /MX only/);
});

test('provider adapters map zerobounce and hunter answers', async () => {
  const f = (body) => async () => ({ ok: true, json: async () => body });
  assert.equal((await contacts.providerCheck('a@b.co', { provider: 'zerobounce', key: 'k', fetchImpl: f({ status: 'valid' }) })).status, 'valid');
  assert.equal((await contacts.providerCheck('a@b.co', { provider: 'zerobounce', key: 'k', fetchImpl: f({ status: 'catch-all' }) })).status, 'risky');
  assert.equal((await contacts.providerCheck('a@b.co', { provider: 'hunter', key: 'k', fetchImpl: f({ data: { status: 'invalid' } }) })).status, 'invalid');
});

test('url check refuses private addresses and plain http (SSRF guard)', async () => {
  const lookup = async () => [{ address: '10.0.0.5' }];
  assert.equal((await contacts.urlReachable('https://internal.example/', { lookup })).ok, false);
  assert.equal((await contacts.urlReachable('http://x.example/')).ok, false);
  const pub = await contacts.urlReachable('https://x.example/', { lookup: async () => [{ address: '93.184.216.34' }], fetchImpl: async () => ({ status: 200 }) });
  assert.equal(pub.ok, true);
});

test('demo prospects are never fetched; verified route raises reply score; use-email enforces rules', async () => {
  const u = as('v' + uniq()); const ev = (await u.post('/events', {})).body.event; await u.patch(`/events/${ev.id}`, { city: 'Bangalore', target_amount: 30000 });
  await u.post(`/events/${ev.id}/discover`, { count: 10 }); await worker.drain();
  const rows = (await u.get(`/events/${ev.id}/prospects`)).body;
  const withEmail = rows.find((r) => r.routes.some((x) => x.type === 'email'));
  const r = (await u.post(`/events/${ev.id}/prospects/${withEmail.id}/verify`)).body;
  assert.equal(r.demo, true); assert.ok(r.lead.routes.every((x) => x.verified === false && /Demo data/.test(x.check)));
  const email = withEmail.routes.find((x) => x.type === 'email').value;
  assert.equal((await u.post(`/events/${ev.id}/prospects/${withEmail.id}/use-email`, { email: 'someone@else.test' })).status, 404); // never a made-up address
  const used = (await u.post(`/events/${ev.id}/prospects/${withEmail.id}/use-email`, { email })).body;
  assert.equal(used.email, email);
  // real (non-demo) path with a mocked provider: valid raises confidence, invalid blocks use
  getMemDb().store.companies.find((c) => c.id === withEmail.company_id).source = 'research';
  contacts.setAdapter(async (a) => (a === email ? { status: 'valid', confidence: 'high', method: 'mock', detail: 'ok' } : { status: 'invalid', confidence: 'high', method: 'mock', detail: 'bad' }));
  const v = (await u.post(`/events/${ev.id}/prospects/${withEmail.id}/verify`)).body.lead;
  assert.ok(v.routes.find((x) => x.value === email && x.verified && x.confidence === 'high'));
  contacts.setAdapter(async () => ({ status: 'invalid', confidence: 'high', method: 'mock', detail: 'bad' }));
  await u.post(`/events/${ev.id}/prospects/${withEmail.id}/verify`);
  assert.equal((await u.post(`/events/${ev.id}/prospects/${withEmail.id}/use-email`, { email })).status, 400);
  contacts.setAdapter(null);
});

test('find-route says plainly when live search is unavailable', async () => {
  const u = as('f' + uniq()); const ev = (await u.post('/events', {})).body.event; await u.patch(`/events/${ev.id}`, { city: 'Bangalore' });
  await u.post(`/events/${ev.id}/discover`, { count: 2 }); await worker.drain();
  const p = (await u.get(`/events/${ev.id}/prospects`)).body[0];
  const r = (await u.post(`/events/${ev.id}/prospects/${p.id}/find-route`)).body;
  assert.equal(r.added, 0); assert.match(r.note, /not configured/);
});
