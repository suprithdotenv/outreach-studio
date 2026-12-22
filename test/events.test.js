const test = require('node:test');
const assert = require('node:assert/strict');
const { as, uniq } = require('./helpers');
const brief = require('../src/services/brief');

test('presets cover all seven segments', async () => {
  const u = as('b' + uniq());
  const r = await u.get('/events/presets');
  assert.deepEqual(r.body.map((p) => p.key).sort(), ['agency', 'club', 'community', 'creator', 'fest', 'ngo', 'startup']);
});

test('brief chat builds a profile, asks one follow-up at a time, and finishes', async () => {
  const u = as('b' + uniq());
  const ev = (await u.post('/events', { segment: 'club' })).body.event;
  assert.equal(ev.city, 'Bangalore'); // default city is a setting
  assert.ok(ev.chat[0].text);
  let r = (await u.post(`/events/${ev.id}/turn`, { message: 'Our coding club is hosting a hackathon called "CodeSprint 2027" on 14 Feb 2027 in Bangalore for 300 engineering students aged 18-22.' })).body;
  assert.equal(r.event.name, 'CodeSprint 2027'); assert.equal(r.event.event_date, '2027-02-14'); assert.equal(r.event.audience.size, 300);
  assert.equal(r.next.field, 'target_amount'); // asks exactly one thing
  r = (await u.post(`/events/${ev.id}/turn`, { message: 'We need ₹30k by 1 Feb 2027. Food and prizes count too. Stall and logo on banner for sponsors. No alcohol brands.' })).body;
  assert.equal(r.event.target_amount, 30000); assert.equal(r.event.ask_type, 'both'); assert.equal(r.event.money_needed_by, '2027-02-01');
  assert.ok(r.event.constraints.includes('no alcohol brands'));
  assert.equal(r.next, null);
  assert.ok(r.event.chat.length >= 5);
});

test('reality check on an oversized ask; user corrections are saved with confidence 1', async () => {
  const u = as('b' + uniq());
  const ev = (await u.post('/events', { segment: 'club' })).body.event;
  const r = (await u.post(`/events/${ev.id}/turn`, { message: 'We are a 40 student club and need ₹2 lakh.' })).body;
  assert.ok(r.reality && /per head/.test(r.reality.message));
  const p = (await u.patch(`/events/${ev.id}`, { city: 'Pune', target_amount: 50000 })).body;
  assert.equal(p.event.city, 'Pune'); assert.equal(p.event.field_confidence.city, 1);
  assert.equal((await u.patch(`/events/${ev.id}`, { segment: 'bogus' })).status, 400);
});

test('events are private to their org and the free plan allows one active event', async () => {
  const a = as('a' + uniq()); const b = as('b' + uniq());
  const e1 = (await a.post('/events', {})).body.event;
  assert.equal((await b.get(`/events/${e1.id}`)).status, 404);
  const second = await a.post('/events', {});
  assert.equal(second.status, 402); assert.equal(second.body.details.code, 'plan_limit');
  assert.equal((await a.patch(`/events/${e1.id}`, { status: 'archived' })).status, 200);
  assert.equal((await a.post('/events', {})).status, 201);
});

test('team members of the org can read and edit the event', async () => {
  const o = as('o' + uniq()); const org = (await o.get('/orgs/me')).body.org;
  await o.post('/billing/dev-plan', { plan: 'club' });
  const inv = (await o.post(`/orgs/${org.id}/invites`, { email: 't@club.test' })).body;
  const t = as('t' + uniq(), 't@club.test'); await t.post('/orgs/accept', { token: inv.token });
  const ev = (await o.post('/events', {})).body.event;
  assert.equal((await t.get(`/events/${ev.id}`)).status, 200);
  assert.equal((await t.patch(`/events/${ev.id}`, { name: 'Team edit' })).body.event.name, 'Team edit');
});

test('heuristic parses lakh amounts, in-kind, and dates', () => {
  const r = brief.heuristic('Marathon on 2027-03-05 in Pune with 5,000 runners, raise Rs 2 lakh, snacks and t-shirts welcome');
  assert.equal(r.patch.event_date, '2027-03-05'); assert.equal(r.patch.audience.size, 5000); assert.equal(r.patch.target_amount, 200000); assert.equal(r.patch.ask_type, 'both');
});
