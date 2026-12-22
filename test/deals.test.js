const test = require('node:test');
const assert = require('node:assert/strict');
process.env.RESEARCH_MOCK = '1';
const { as, uniq } = require('./helpers');
const worker = require('../src/services/research/worker');
const replies = require('../src/services/replies');

async function setup(plan) {
  const u = as('dl' + uniq()); const ev = (await u.post('/events', {})).body.event;
  await u.patch(`/events/${ev.id}`, { name: 'CodeSprint', city: 'Bangalore', target_amount: 40000, audience: { size: 300, age: '18-22' }, offer: ['logo on banner', 'stall'] });
  if (plan) { const o = (await u.get('/orgs/me')).body; await u.post('/billing/dev-plan', { plan }); }
  await u.post(`/events/${ev.id}/discover`, { count: 3 }); await worker.drain();
  return { u, ev, p: (await u.get(`/events/${ev.id}/prospects`)).body[0] };
}

test('reply classifier and grounded suggestions', async () => {
  assert.equal(replies.classify('How many students will attend?'), 'footfall');
  assert.equal(replies.classify('Please unsubscribe me'), 'stop');
  assert.equal(replies.classify('Sorry, not interested this year'), 'no');
  assert.equal(replies.classify('We can do Rs 5,000 instead'), 'amount');
  assert.equal(replies.amountIn('We can do Rs 5,000'), 5000); assert.equal(replies.amountIn('around 10k'), 10000);
  const s = await replies.suggest({ event: { audience: { size: 300 }, offer: ['logo'] }, lead: { company: 'X', ask_min: 3000, ask_max: 8000 }, incoming: 'What is the footfall?', sender: 'Asha' });
  assert.match(s.text, /300/); assert.equal(s.safety, 'PASS');
  const low = await replies.suggest({ event: { offer: ['logo'] }, lead: { ask_min: 3000, ask_max: 8000 }, incoming: 'We can do Rs 1000', sender: 'A' });
  assert.match(low.note, /below/);
});

test('deal room: plan gate, stage changes, amount required, notes and totals', async () => {
  const { u, ev, p } = await setup();
  assert.equal((await u.get(`/events/${ev.id}/deals`)).status, 402); // free plan
  await u.post('/billing/dev-plan', { plan: 'club' });
  const d = (await u.get(`/events/${ev.id}/deals`)).body; assert.equal(d.columns.researched.length, 3);
  assert.equal((await u.patch(`/events/${ev.id}/deals/${p.id}`, { stage: 'bogus' })).status, 400);
  const need = await u.patch(`/events/${ev.id}/deals/${p.id}`, { stage: 'confirmed' }); assert.equal(need.status, 400);
  assert.equal((await u.patch(`/events/${ev.id}/deals/${p.id}`, { stage: 'confirmed', amount: 12000 })).status, 200);
  assert.equal((await u.patch(`/events/${ev.id}/deals/${p.id}`, { stage: 'paid' })).status, 200);
  const d2 = (await u.get(`/events/${ev.id}/deals`)).body; assert.equal(d2.raised, 12000); assert.equal(d2.paid, 12000);
  await u.post(`/events/${ev.id}/deals/${p.id}/notes`, { body: 'Called the owner' });
  const n = (await u.get(`/events/${ev.id}/deals/${p.id}/notes`)).body.notes; assert.ok(n.some((x) => x.kind === 'note') && n.some((x) => x.kind === 'stage'));
  const other = as('x' + uniq()); assert.equal((await other.get(`/events/${ev.id}/deals`)).status, 404);
});

test('suggest-reply saves the thread, marks replied, never sends', async () => {
  const { u, ev, p } = await setup(); await u.post('/billing/dev-plan', { plan: 'club' });
  const r = await u.post(`/events/${ev.id}/deals/${p.id}/suggest-reply`, { incoming: 'Sounds good, what do we get in return?' });
  assert.equal(r.status, 200); assert.equal(r.body.intent, 'benefits'); assert.match(r.body.text, /logo/);
  const lead = (await u.get(`/events/${ev.id}/prospects`)).body.find((x) => x.id === p.id); assert.equal(lead.deal_stage, 'replied');
  assert.equal((await u.post(`/events/${ev.id}/deals/${p.id}/suggest-reply`, { incoming: '' })).status, 400);
});

test('team members share the deal room', async () => {
  const { u, ev, p } = await setup(); await u.post('/billing/dev-plan', { plan: 'fest' });
  const o = (await u.get('/orgs/me')).body; const org = o.org || o.organisation || o;
  const inv = await u.post(`/orgs/${org.id}/invites`, { email: 'mate@club.test' }); assert.equal(inv.status < 300, true, JSON.stringify(inv.body));
  const mate = as('mate' + uniq(), 'mate@club.test'); const acc = await mate.post('/orgs/accept', { token: inv.body.token }); assert.equal(acc.status < 300, true, JSON.stringify(acc.body));
  await mate.put('/orgs/active', { org_id: org.id });
  assert.equal((await mate.get(`/events/${ev.id}/deals`)).status, 200);
  assert.equal((await mate.post(`/events/${ev.id}/deals/${p.id}/notes`, { body: 'hi from teammate' })).status, 201);
  const notes = (await u.get(`/events/${ev.id}/deals/${p.id}/notes`)).body.notes; assert.ok(notes.some((x) => x.body === 'hi from teammate'));
});
