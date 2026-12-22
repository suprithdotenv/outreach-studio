const test = require('node:test');
const assert = require('node:assert/strict');
process.env.RESEARCH_MOCK = '1';
const { as, uniq } = require('./helpers');
const worker = require('../src/services/research/worker');
const pitch = require('../src/services/pitch');
const { getMemDb } = require('../src/middleware/auth');

async function setup(name = 'p') {
  const u = as(name + uniq()); const ev = (await u.post('/events', { segment: 'club' })).body.event;
  await u.patch(`/events/${ev.id}`, { name: 'CodeSprint', city: 'Bangalore', event_date: '2027-02-14', target_amount: 30000, audience: { size: 300, age: '18-22', interests: ['tech'] }, ask_type: 'both', offer: ['logo on banner', 'stall'], credibility: ['RVCE Coding Club'] });
  assert.equal((await u.put('/settings', { sender_name: 'Asha Rao', sender_email: 'asha@club.test', physical_address: '1 College Rd, Bangalore' })).status, 200);
  await u.post(`/events/${ev.id}/discover`, { count: 6 }); await worker.drain();
  const rows = (await u.get(`/events/${ev.id}/prospects`)).body;
  return { u, ev, rows };
}

test('email pitch is grounded, 80-150 words, reviewed, safety-checked and pending', async () => {
  const { u, ev, rows } = await setup();
  const r = (await u.post(`/events/${ev.id}/prospects/${rows[0].id}/pitch`, { tone: 'student' })).body;
  const m = r.message;
  assert.equal(m.approval_status, 'pending'); assert.equal(m.channel, 'email'); assert.equal(m.validation_result, 'PASS');
  assert.ok(pitch.words(m.body) >= 80 && pitch.words(m.body) <= 150, `words ${pitch.words(m.body)}`);
  assert.ok(m.facts_used.some((f) => f.startsWith('c:')) && m.facts_used.includes('ev:name'));
  assert.ok(r.facts.every((f) => f.source === 'event' || /^https:/.test(f.url)));
  assert.ok(m.reviewer_score >= 70); assert.ok(m.prompt_version && m.provider === 'template');
  assert.match(m.body, /Asha Rao/); assert.doesNotMatch(m.body, /\[Your name\]/); // sender filled in
  assert.doesNotMatch(m.body, /guarantee|act now/i);
  // regenerating replaces the pending draft instead of creating a duplicate
  const again = (await u.post(`/events/${ev.id}/prospects/${rows[0].id}/pitch`, { tone: 'professional' })).body.message;
  assert.equal(again.id, m.id); assert.equal(again.tone, 'professional');
  assert.equal((await u.post(`/events/${ev.id}/prospects/${rows[0].id}/pitch`, { tone: 'rude' })).status, 400);
});

test('walk-in and phone scripts are generated, safety-checked and stored per channel', async () => {
  const { u, ev, rows } = await setup();
  const w = (await u.post(`/events/${ev.id}/prospects/${rows[0].id}/pitch`, { kind: 'walkin' })).body.message;
  const p = (await u.post(`/events/${ev.id}/prospects/${rows[0].id}/pitch`, { kind: 'phone' })).body.message;
  assert.equal(w.channel, 'walkin'); assert.equal(p.channel, 'phone'); assert.match(w.body, /Walk-in script/); assert.match(p.body, /If they say/);
  assert.equal(w.validation_result, 'PASS'); assert.equal(w.subject, null);
  assert.equal((await u.get(`/events/${ev.id}/pitches`)).body.length, 2);
});

test('grounding guard drops ungrounded facts and invented numbers', () => {
  const facts = [{ id: 'ev:audience', text: 'About 300 people attend' }, { id: 'c:e1', text: 'Cafe: sponsored a hackathon in 2025' }];
  const g = pitch.groundSentences([
    { text: 'About 300 people attend.', kind: 'fact', fact_ids: ['ev:audience'] },
    { text: 'You sponsored a hackathon in 2025.', kind: 'fact', fact_ids: ['c:e1'] },
    { text: 'You sponsored 40 events last year.', kind: 'fact', fact_ids: ['c:e1'] }, // invented number
    { text: 'You loved our last edition.', kind: 'fact', fact_ids: [] },              // no fact id
    { text: 'Would you like a call?', kind: 'ask', fact_ids: [] },
  ], facts);
  assert.equal(g.kept.length, 3); assert.equal(g.dropped, 2); assert.deepEqual(g.used.sort(), ['c:e1', 'ev:audience']);
});

test('retrieval returns only this organisation\'s sent emails that got replies, best tier match first', async () => {
  const { u, ev, rows } = await setup();
  const db = getMemDb().forUser((await u.get('/orgs/me')).body.user_id);
  assert.deepEqual(await pitch.examplesFor(db, { tier: 'micro', segment: 'club' }), []);
  const lead = rows.find((r) => r.tier === 'micro');
  const m = (await u.post(`/events/${ev.id}/prospects/${lead.id}/pitch`, {})).body.message;
  const admin = getMemDb().admin();
  await admin.from('generated_messages').update({ approval_status: 'approved' }).eq('id', m.id);
  await admin.from('generated_messages').update({ approval_status: 'sent' }).eq('id', m.id);
  await admin.from('leads').update({ deal_stage: 'replied' }).eq('id', lead.id);
  const ex = await pitch.examplesFor(db, { tier: 'micro', segment: 'club' });
  assert.equal(ex.length, 1); assert.equal(ex[0].id, m.id);
  const other = getMemDb().forUser('00000000-0000-4000-8000-0000000000ff');
  assert.deepEqual(await pitch.examplesFor(other, { tier: 'micro', segment: 'club' }), []);
});

test('editing an AI draft keeps the original for draft-vs-final learning; bulk portfolio drafting skips lost prospects', async () => {
  const { u, ev, rows } = await setup();
  await u.post(`/events/${ev.id}/portfolio`);
  const bulk = (await u.post(`/events/${ev.id}/pitch-bulk`, { portfolio: true })).body;
  assert.ok(bulk.drafted.length >= 3);
  const mid = bulk.drafted[0].message_id;
  const orig = (await u.get(`/messages/${mid}`)).body.body;
  const edited = (await u.put(`/messages/${mid}`, { subject: 'Hello', body: orig + '\n\nP.S. Happy to visit in person.' })).body;
  assert.equal(edited.original_body, orig); assert.equal(edited.approval_status, 'pending');
  assert.ok(getMemDb().store.outreach_events.some((e) => e.type === 'edited' && e.lead_id === edited.lead_id));
  assert.equal((await u.post(`/events/${ev.id}/pitch-bulk`, {})).status, 400);
});
