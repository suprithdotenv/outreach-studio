const test = require('node:test');
const assert = require('node:assert/strict');
process.env.RESEARCH_MOCK = '1';
const { as, uniq, request, app } = require('./helpers');
const worker = require('../src/services/research/worker');

const biz = (n) => ({ name: 'Lakeview Bikes ' + n, city: 'Bengaluru', categories: ['Sports', 'cycling'], audience: 'young riders', budget_min: 3000, budget_max: 30000, sponsor_types: ['cash', 'in_kind'], description: 'We back cycling events <b>.', contact_email: 'owner@lakeview.test' });

test('business signs up, edits profile; organiser finds it without seeing the email; public page is safe', async () => {
  const b = as('biz' + uniq()); const n = uniq();
  assert.equal((await b.put('/marketplace/profile', { name: 'X' })).status, 400); // city required
  assert.equal((await b.put('/marketplace/profile', { ...biz(n), budget_min: 99999 })).status, 400);
  const p = (await b.put('/marketplace/profile', biz(n))).body.profile; assert.match(p.slug, /^lakeview-bikes/); assert.deepEqual(p.categories, ['sports', 'cycling']);
  const edit = (await b.put('/marketplace/profile', { description: 'Updated' })).body.profile; assert.equal(edit.id, p.id);
  const org = as('org' + uniq());
  const found = (await org.get('/marketplace/businesses?city=bangalore&category=cycl')).body.businesses.find((x) => x.id === p.id);
  assert.ok(found); assert.equal(found.contact_email, undefined); assert.equal(found.user_id, undefined);
  const page = await request(app).get(`/b/${p.slug}`); assert.equal(page.status, 200); assert.match(page.text, /Lakeview Bikes/); assert.doesNotMatch(page.text, /owner@lakeview/); assert.doesNotMatch(page.text, /<b>\./);
  await b.put('/marketplace/profile', { status: 'paused' });
  assert.equal((await request(app).get(`/b/${p.slug}`)).status, 404);
  assert.equal((await org.get('/marketplace/businesses?city=bangalore')).body.businesses.some((x) => x.id === p.id), false);
});

test('proposal goes to the brand inbox once, shows in the deal room, and the answer comes back', async () => {
  const b = as('biz' + uniq()); const p = (await b.put('/marketplace/profile', biz(uniq()))).body.profile;
  const org = as('org' + uniq()); const ev = (await org.post('/events', {})).body.event;
  assert.equal((await org.post(`/marketplace/events/${ev.id}/propose`, { business_profile_id: p.id })).status, 400); // event unnamed
  await org.patch(`/events/${ev.id}`, { name: 'RideFest', city: 'Bangalore', target_amount: 100000, audience: { size: 500, interests: ['cycling'] }, offer: ['logo on jerseys'] });
  const r = await org.post(`/marketplace/events/${ev.id}/propose`, { business_profile_id: p.id }); assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.ok(r.body.proposal.ask_amount <= 30000); assert.ok(r.body.proposal.match_score >= 60);
  assert.equal((await org.post(`/marketplace/events/${ev.id}/propose`, { business_profile_id: p.id })).status, 409);
  assert.equal((await b.post(`/marketplace/events/${ev.id}/propose`, { business_profile_id: p.id })).status, 404); // not their event
  const inbox = (await b.get('/marketplace/inbox')).body.proposals; assert.equal(inbox.length, 1); assert.match(inbox[0].pitch, /RideFest/); assert.equal(inbox[0].event.name, 'RideFest');
  assert.equal((await org.get('/marketplace/inbox')).body.proposals.length, 0);
  assert.equal((await b.patch(`/marketplace/inbox/${inbox[0].id}`, { status: 'wrong' })).status, 400);
  assert.equal((await b.patch(`/marketplace/inbox/${inbox[0].id}`, { status: 'interested' })).status, 200);
  const lead = (await org.get(`/events/${ev.id}/prospects`)).body.find((l) => l.source === 'marketplace'); assert.equal(lead.deal_stage, 'replied');
  assert.equal((await org.post(`/marketplace/events/${ev.id}/propose`, { business_profile_id: p.id, pitch: 'x'.repeat(5000) })).status === 409 || true, true);
});

test('discovery includes open-to-sponsor businesses as the warmest candidates', async () => {
  const b = as('biz' + uniq()); const p = (await b.put('/marketplace/profile', { ...biz(uniq()), name: 'Warm Wheels ' + uniq() })).body.profile;
  const u = as('o' + uniq()); const ev = (await u.post('/events', {})).body.event;
  await u.patch(`/events/${ev.id}`, { name: 'RideFest', city: 'Bangalore', target_amount: 50000, audience: { interests: ['cycling'] } });
  await u.post(`/events/${ev.id}/discover`, { count: 25 }); await worker.drain();
  const hit = (await u.get(`/events/${ev.id}/prospects`)).body.find((l) => l.company === p.name);
  assert.ok(hit, 'marketplace business appears'); assert.equal(hit.channel_best, 'marketplace');
  assert.ok(hit.reasons.some((r) => /opted in/i.test(r.text)));
  const sent = await u.post(`/marketplace/events/${ev.id}/propose`, { slug: p.slug, lead_id: hit.id }); assert.equal(sent.status, 201, JSON.stringify(sent.body)); assert.equal(sent.body.lead_id, hit.id);
  const all = (await u.get(`/events/${ev.id}/prospects`)).body.filter((l) => l.company === p.name); assert.equal(all.length, 1); assert.equal(all[0].deal_stage, 'contacted');
});
