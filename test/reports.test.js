const test = require('node:test');
const assert = require('node:assert/strict');
process.env.RESEARCH_MOCK = '1';
const { as, uniq, request, app } = require('./helpers');
const worker = require('../src/services/research/worker');

async function setup() {
  const u = as('r' + uniq()); const ev = (await u.post('/events', {})).body.event;
  await u.patch(`/events/${ev.id}`, { name: 'CodeSprint', city: 'Bangalore', target_amount: 40000, offer: ['Logo on banner', 'Social media post'] });
  await u.post(`/events/${ev.id}/discover`, { count: 2 }); await worker.drain();
  const p = (await u.get(`/events/${ev.id}/prospects`)).body[0];
  return { u, ev, p };
}

test('deliverables and reports are plan-gated', async () => {
  const { u, ev } = await setup();
  assert.equal((await u.get(`/events/${ev.id}/deliverables`)).status, 402);
  assert.equal((await u.get(`/events/${ev.id}/reports`)).status, 402);
});

test('deliverables: seed from offer, https-only proof, completion moves deal to delivered', async () => {
  const { u, ev, p } = await setup(); await u.post('/billing/dev-plan', { plan: 'fest' });
  await u.patch(`/events/${ev.id}/deals/${p.id}`, { stage: 'paid', amount: 15000 });
  assert.equal((await u.get(`/events/${ev.id}/deliverables`)).body.sponsors.length, 1);
  const c = (await u.post(`/events/${ev.id}/deliverables`, { lead_id: p.id, from_offer: true })).body.created; assert.equal(c.length, 2);
  assert.equal((await u.post(`/events/${ev.id}/deliverables`, { lead_id: p.id, from_offer: true })).body.created.length, 0); // no duplicates
  assert.equal((await u.patch(`/events/${ev.id}/deliverables/${c[0].id}`, { proof_url: 'http://x.test/a.jpg' })).status, 400);
  assert.equal((await u.patch(`/events/${ev.id}/deliverables/${c[0].id}`, { proof_url: 'javascript:alert(1)' })).status, 400);
  await u.patch(`/events/${ev.id}/deliverables/${c[0].id}`, { status: 'done', proof_url: 'https://photos.example/a.jpg' });
  let lead = (await u.get(`/events/${ev.id}/prospects`)).body.find((x) => x.id === p.id); assert.equal(lead.deal_stage, 'paid');
  await u.patch(`/events/${ev.id}/deliverables/${c[1].id}`, { status: 'done' });
  lead = (await u.get(`/events/${ev.id}/prospects`)).body.find((x) => x.id === p.id); assert.equal(lead.deal_stage, 'delivered');
  assert.equal((await as('z' + uniq()).get(`/events/${ev.id}/deliverables`)).status, 404);
});

test('report: create, sanitise, PDF, publish and public page by token only', async () => {
  const { u, ev, p } = await setup(); await u.post('/billing/dev-plan', { plan: 'fest' });
  await u.patch(`/events/${ev.id}/deals/${p.id}`, { stage: 'confirmed', amount: 10000 });
  await u.post(`/events/${ev.id}/deliverables`, { lead_id: p.id, titles: ['Logo on banner <b>'] });
  const r = (await u.post(`/events/${ev.id}/reports`, { lead_id: p.id, summary: 'Great event <script>x</script>', stats: { attendance: 320, reach: 5000, 'bad key!': 1 }, photos: [{ url: 'https://p.example/1.jpg', caption: 'Stage' }] })).body;
  assert.equal((await u.post(`/events/${ev.id}/reports`, { photos: [{ url: 'http://insecure.example/x.jpg' }] })).status, 400);
  assert.equal((await u.post(`/events/${ev.id}/reports`, { photos: [{ url: 'javascript:1' }] })).status, 400);
  assert.ok(r.stats, JSON.stringify(r));
  assert.deepEqual(r.stats, { attendance: 320, reach: 5000 }); assert.equal(r.photos.length, 1); assert.equal(r.share_url, null);
  assert.equal((await request(app).get(`/r/${r.token}`)).status, 404); // not published yet
  const pdf = await u.post(`/events/${ev.id}/reports/${r.id}/pdf`); assert.equal(pdf.status, 201);
  const dl = await u.get(`/documents/${pdf.body.document_id}/download`).buffer().parse((q, cb) => { const c = []; q.on('data', (x) => c.push(x)); q.on('end', () => cb(null, Buffer.concat(c))); });
  assert.equal(dl.body.slice(0, 5).toString(), '%PDF-');
  const pub = (await u.patch(`/events/${ev.id}/reports/${r.id}`, { published: true })).body; assert.match(pub.share_url, /\/r\//);
  const page = await request(app).get(`/r/${r.token}`); assert.equal(page.status, 200);
  assert.match(page.text, /320/); assert.doesNotMatch(page.text, /<script>x/); assert.match(page.text, /&lt;b&gt;/); assert.match(page.headers['content-security-policy'], /default-src 'none'/);
  assert.equal((await request(app).get('/r/short')).status, 404);
  await u.patch(`/events/${ev.id}/reports/${r.id}`, { published: false });
  assert.equal((await request(app).get(`/r/${r.token}`)).status, 404);
});
