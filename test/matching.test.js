const test = require('node:test');
const assert = require('node:assert/strict');
process.env.RESEARCH_MOCK = '1';
const { as, uniq } = require('./helpers');
const worker = require('../src/services/research/worker');
const m = require('../src/services/matching');
const { getMemDb } = require('../src/middleware/auth');

const club = { segment: 'club', city: 'Bangalore', target_amount: 60000, ask_type: 'both', audience: { size: 300, interests: ['tech', 'coding'] }, event_date: '2099-02-14' };
const cafe = { name: 'Cafe', tier: 'micro', city: 'Bangalore', category: 'cafe', tags: ['tech', 'student'], evidence: [{ id: 'e1', kind: 'sponsored_event', claim: 'Gave coffee for a hackathon', url: 'https://example.com/a' }], routes: [{ type: 'walk_in', value: 'owner at counter', source_url: 'https://example.com/a', confidence: 'medium' }] };

test('capacity: a Rs 2 lakh ask to a cafe scores near zero; a fitting ask scores high', () => {
  assert.ok(m.capacity({ ...club, ask_max: 200000 }, 'micro').score <= 15);
  assert.ok(m.capacity({ ...club, ask_max: 15000 }, 'micro').score >= 90);
  assert.ok(m.capacity({ ...club, ask_max: 200000 }, 'mid').score > 60);
});

test('a nearby micro sponsor with evidence and a walk-in route outranks a large brand reachable only by an agency form', () => {
  const big = { name: 'Big', tier: 'large', city: 'India', category: 'beverage', tags: ['student'], evidence: [{ id: 'e1', kind: 'sponsorship_page', claim: 'Routes via agency', url: 'https://example.com/b' }], routes: [{ type: 'form', value: 'https://example.com/b', source_url: 'https://example.com/b', confidence: 'medium' }] };
  const a = m.scoreOne({ ...club, ask_max: 15000 }, cafe); const b = m.scoreOne({ ...club, ask_max: 15000 }, big);
  assert.ok(a.expected_value > b.expected_value, `${a.expected_value} vs ${b.expected_value}`);
  assert.equal(a.channel_best, 'walk_in'); assert.ok(a.reasons.some((r) => r.url && r.kind === 'willingness'));
});

test('no route means a low reply score and none confidence (no route is ever invented)', () => {
  const s = m.scoreOne(club, { ...cafe, routes: [] });
  assert.ok(s.reply_score <= 10); assert.equal(s.route_confidence, 'none'); assert.equal(s.channel_best, 'none');
  assert.ok(s.reasons.some((r) => /No verified route/.test(r.text)));
});

test('end to end: research scores prospects with reasons; portfolio covers the target; corrections feed back', async () => {
  const u = as('m' + uniq()); const ev = (await u.post('/events', { segment: 'club' })).body.event;
  await u.patch(`/events/${ev.id}`, { name: 'CodeSprint', city: 'Bangalore', target_amount: 60000, ask_type: 'both', audience: { size: 300, interests: ['tech', 'coding'] } });
  await u.post(`/events/${ev.id}/discover`, { count: 15 }); await worker.drain();
  const rows = (await u.get(`/events/${ev.id}/prospects`)).body;
  assert.equal(rows.length, 15);
  assert.ok(rows.every((r) => r.expected_value != null && r.fit_band && r.reasons.length >= 2 && r.feature_snapshot.model_version));
  assert.ok(rows[0].expected_value >= rows[rows.length - 1].expected_value); // sorted by expected value
  const p = (await u.post(`/events/${ev.id}/portfolio`)).body;
  assert.ok(p.picks.length >= 3); assert.ok(p.picks.some((x) => x.role === 'core')); assert.ok(p.coverage > 0);
  const marked = (await u.get(`/events/${ev.id}/prospects`)).body.filter((r) => r.portfolio_role);
  assert.equal(marked.length, p.picks.length);
  // wrong tier: re-scored with the corrected tier and remembered
  const t = rows.find((r) => r.tier === 'micro');
  assert.equal((await u.patch(`/events/${ev.id}/prospects/${t.id}/feedback`, { feedback: 'wrong_tier' })).status, 400);
  const fixed = (await u.patch(`/events/${ev.id}/prospects/${t.id}/feedback`, { feedback: 'wrong_tier', tier: 'mid' })).body;
  assert.equal(fixed.tier, 'mid'); assert.notEqual(fixed.expected_value, t.expected_value);
  // closed: leaves the portfolio and the pipeline
  const c = rows.find((r) => r.id !== t.id);
  const closed = (await u.patch(`/events/${ev.id}/prospects/${c.id}/feedback`, { feedback: 'closed' })).body;
  assert.equal(closed.deal_stage, 'lost');
  const p2 = (await u.post(`/events/${ev.id}/portfolio`)).body; assert.ok(!p2.picks.some((x) => x.lead_id === c.id));
  const logged = getMemDb().store.outreach_events.filter((e) => e.event_id === ev.id);
  assert.ok(logged.some((e) => e.type === 'scored') && logged.some((e) => e.type === 'corrected') && logged.some((e) => e.type === 'picked'));
});

test('another user cannot read or correct my prospects', async () => {
  const a = as('a' + uniq()); const b = as('b' + uniq());
  const ev = (await a.post('/events', {})).body.event; await a.patch(`/events/${ev.id}`, { city: 'Bangalore', target_amount: 30000 });
  await a.post(`/events/${ev.id}/discover`, { count: 3 }); await worker.drain();
  const r = (await a.get(`/events/${ev.id}/prospects`)).body[0];
  assert.equal((await b.get(`/events/${ev.id}/prospects`)).status, 404);
  assert.equal((await b.patch(`/events/${ev.id}/prospects/${r.id}/feedback`, { feedback: 'closed' })).status, 404);
});
