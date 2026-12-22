const test = require('node:test');
const assert = require('node:assert/strict');
process.env.RESEARCH_MOCK = '1';
const { as, uniq } = require('./helpers');
const worker = require('../src/services/research/worker');

test('carry over last year\'s sponsors with notes; skip declined-contact and duplicates; handover export', async () => {
  const u = as('m' + uniq()); await u.post('/billing/dev-plan', { plan: 'fest' });
  const old = (await u.post('/events', {})).body.event;
  await u.patch(`/events/${old.id}`, { name: 'CodeSprint 2026', city: 'Bangalore', target_amount: 40000, event_date: '2026-02-14' });
  await u.post(`/events/${old.id}/discover`, { count: 3 }); await worker.drain();
  const ps = (await u.get(`/events/${old.id}/prospects`)).body;
  await u.patch(`/events/${old.id}/deals/${ps[0].id}`, { stage: 'paid', amount: 12000 });
  await u.post(`/events/${old.id}/deals/${ps[0].id}/notes`, { body: 'Owner prefers WhatsApp calls' });
  await u.patch(`/events/${old.id}/deals/${ps[1].id}`, { stage: 'lost' });
  const hand = (await u.get(`/events/${old.id}/handover`)).body.markdown; assert.match(hand, /Rs 12,000/); assert.match(hand, /WhatsApp/); assert.match(hand, /declined/);

  const nw = (await u.post('/events', {})).body.event; await u.patch(`/events/${nw.id}`, { name: 'CodeSprint 2027', city: 'Bangalore', target_amount: 50000 });
  const mem = (await u.get(`/events/${nw.id}/memory`)).body; assert.equal(mem.past.length, 1); assert.equal(mem.past[0].sponsors.find((s) => s.relation === 'sponsor').amount, 12000);
  assert.equal((await u.post(`/events/${nw.id}/carry-over`, { from_event_id: nw.id })).status, 400);
  const r = await u.post(`/events/${nw.id}/carry-over`, { from_event_id: old.id }); assert.equal(r.status, 201); assert.equal(r.body.added, 1);
  const lead = (await u.get(`/events/${nw.id}/prospects`)).body[0]; assert.equal(lead.source, 'carryover'); assert.equal(lead.deal_stage, 'researched');
  assert.match(lead.reasons[0].text, /From your records: sponsored CodeSprint 2026 with Rs 12,000/); assert.ok(lead.expected_value != null);
  const notes = (await u.get(`/events/${nw.id}/deals/${lead.id}/notes`)).body.notes; assert.match(notes[0].body, /WhatsApp/);
  const again = await u.post(`/events/${nw.id}/carry-over`, { from_event_id: old.id }); assert.equal(again.body.added, 0); assert.equal(again.body.skipped[0].reason, 'already in this event');
  assert.equal((await as('o' + uniq()).get(`/events/${nw.id}/memory`)).status, 404);
});
