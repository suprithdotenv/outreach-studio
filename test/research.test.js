const test = require('node:test');
const assert = require('node:assert/strict');
process.env.RESEARCH_MOCK = '1';
const { as, uniq } = require('./helpers');
const worker = require('../src/services/research/worker');
const { getMemDb } = require('../src/middleware/auth');
const web = require('../src/services/research/sources/webSearch');

async function mkEvent(u, body = {}) {
  const ev = (await u.post('/events', { segment: 'club' })).body.event;
  await u.patch(`/events/${ev.id}`, { name: 'CodeSprint', city: 'Bangalore', target_amount: 30000, audience: { size: 300, interests: ['tech', 'coding'] }, ...body });
  return ev;
}

test('discover queues a job; the worker adds demo prospects with evidence, tiers and routes', async () => {
  const u = as('r' + uniq()); const ev = await mkEvent(u);
  assert.equal((await u.get('/research/status')).body.mode, 'demo');
  const j = await u.post(`/events/${ev.id}/discover`, { count: 8 });
  assert.equal(j.status, 202);
  assert.equal((await u.post(`/events/${ev.id}/discover`, {})).status, 409); // one running search per event
  await worker.drain();
  const job = (await u.get(`/research/jobs/${j.body.id}`)).body;
  assert.equal(job.status, 'done'); assert.equal(job.result.added, 8); assert.equal(job.result.mode, 'demo');
  const rows = (await u.get(`/events/${ev.id}/prospects`)).body;
  assert.equal(rows.length, 8);
  for (const r of rows) {
    assert.ok(r.company_info.evidence.length >= 1); assert.ok(r.company_info.evidence.every((e) => /^https:\/\//.test(e.url)));
    assert.equal(r.company_info.source, 'demo'); assert.ok(r.tier);
  }
  // a second search adds different companies, never duplicates
  await u.post(`/events/${ev.id}/discover`, { count: 5 }); await worker.drain();
  const again = (await u.get(`/events/${ev.id}/prospects`)).body;
  assert.equal(again.length, 13); assert.equal(new Set(again.map((r) => r.company_id)).size, 13);
});

test('companies are shared across users; constraints and "no big brands" filter results; credits are spent', async () => {
  const a = as('c' + uniq()); const b = as('c' + uniq());
  const ea = await mkEvent(a); const eb = await mkEvent(b);
  await a.post(`/events/${ea.id}/discover`, { count: 20, no_big_brands: true }); await worker.drain();
  const ra = (await a.get(`/events/${ea.id}/prospects`)).body;
  assert.ok(ra.length > 0 && ra.every((r) => r.tier !== 'large'));
  const companiesAfterA = getMemDb().store.companies.length;
  await b.post(`/events/${eb.id}/discover`, { count: 5 }); await worker.drain();
  assert.equal(getMemDb().store.companies.length, companiesAfterA); // cache reused: no duplicates
  assert.equal((await b.get(`/events/${eb.id}/prospects`)).body.length, 5);
  const org = (await b.get('/orgs/me')).body.org;
  assert.equal(org.credits, 25 - 5); // free plan: 25 credits, 5 spent
});

test('out of credits: results are capped at the remaining credits and the next request is refused', async () => {
  const u = as('cr' + uniq()); const ev = await mkEvent(u);
  const org = (await u.get('/orgs/me')).body.org;
  await getMemDb().admin().from('organisations').update({ credits: 2 }).eq('id', org.id);
  const j = (await u.post(`/events/${ev.id}/discover`, { count: 5 })).body; await worker.drain();
  const job = (await u.get(`/research/jobs/${j.id}`)).body;
  assert.equal(job.result.added, 2); assert.equal(job.result.out_of_credits, true);
  const r = await u.post(`/events/${ev.id}/discover`, {}); assert.equal(r.status, 402); assert.equal(r.body.details.code, 'no_credits');
});

test('web source sanitizer drops candidates without https evidence, guessed/personal emails and LinkedIn', () => {
  const out = web.sanitize({ companies: [
    { name: 'Good Cafe', tier: 'micro', evidence: [{ kind: 'sponsored_event', claim: 'Sponsored a hackathon', url: 'https://cafe.example/news' }], routes: [{ type: 'email', value: 'hello@cafe.example', source_url: 'https://cafe.example/contact' }, { type: 'email', value: 'owner@gmail.com', source_url: 'https://cafe.example/contact' }, { type: 'email', value: 'x@cafe.example', source_url: '' }] },
    { name: 'No Evidence Ltd', evidence: [{ claim: 'x', url: 'http://insecure.example' }], routes: [] },
    { name: 'LinkedIn Only', evidence: [{ claim: 'profile', url: 'https://www.linkedin.com/company/x' }], routes: [] },
  ] }, 'Bangalore');
  assert.equal(out.length, 1); assert.equal(out[0].routes.length, 1); assert.equal(out[0].routes[0].value, 'hello@cafe.example');
});
