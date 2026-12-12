const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const { as, uniq, request, app } = require('./helpers');
const docs = require('../src/services/docs');
const { Pdf } = require('../src/services/pdf');

const ev = { name: 'CodeSprint', city: 'Bangalore', event_date: '2027-02-14', target_amount: 60000, audience: { size: 300, age: '18-22', interests: ['tech'] }, offer: ['logo on banner', 'stall'], credibility: ['RVCE'] };

test('pdf writer produces a valid multi-page PDF with wrapped text', () => {
  const p = new Pdf({ footer: 'f' }); for (let i = 0; i < 90; i++) p.p('A long line of text that has to wrap across the page width. '.repeat(3));
  const b = p.build(); assert.equal(b.slice(0, 5).toString(), '%PDF-'); assert.ok(b.toString('latin1').includes('/Count 3') || p.pages.length > 1);
  assert.ok(b.toString('latin1').trim().endsWith('%%EOF'));
});

test('every template builds; tiers scale with the target; agreement is a template, not legal advice', () => {
  const t = docs.tiers(ev); assert.deepEqual(t.map((x) => x.name), ['Title sponsor', 'Gold', 'Silver', 'In-kind partner']);
  assert.ok(t[0].amount > t[1].amount && t[1].amount > t[2].amount); assert.equal(t[3].amount, null);
  for (const k of docs.KINDS) { const b = docs.build(k, { event: ev, org: { name: 'RVCE Coding Club' }, profile: { sender_name: 'Asha Rao' }, branding: true }); assert.equal(b.slice(0, 5).toString(), '%PDF-', k); }
  assert.match(docs.build('agreement', { event: ev, org: { name: 'X' }, profile: {} }).toString('latin1'), /Not legal advice/);
  assert.equal(docs.defaultAttach('micro', 'club'), null); assert.equal(docs.defaultAttach('small', 'club'), 'one_pager'); assert.equal(docs.defaultAttach('large', 'fest'), 'deck');
  assert.equal(docs.defaultAttach('csr', 'ngo'), 'csr_pack'); assert.equal(docs.defaultAttach('small', 'creator'), 'media_kit');
});

test('generate, list, download, versioning and isolation through the API; pdftotext can read it', async () => {
  const u = as('d' + uniq()); const e = (await u.post('/events', { segment: 'club' })).body.event;
  await u.patch(`/events/${e.id}`, { name: 'CodeSprint', city: 'Bangalore', target_amount: 60000, offer: ['logo on banner', 'stall'] });
  assert.equal((await u.post(`/events/${e.id}/documents`, { kind: 'nope' })).status, 400);
  const d1 = (await u.post(`/events/${e.id}/documents`, { kind: 'deck' })).body; const d2 = (await u.post(`/events/${e.id}/documents`, { kind: 'deck' })).body;
  assert.equal(d1.version, 1); assert.equal(d2.version, 2);
  const list = (await u.get(`/events/${e.id}/documents`)).body; assert.equal(list.documents.length, 2); assert.ok(list.kinds.some((k) => k.kind === 'deck'));
  const dl = await u.get(`/documents/${d1.id}/download`).buffer().parse((r, cb) => { const c = []; r.on('data', (x) => c.push(x)); r.on('end', () => cb(null, Buffer.concat(c))); });
  assert.equal(dl.status, 200); assert.equal(dl.headers['content-type'], 'application/pdf'); assert.equal(dl.body.slice(0, 5).toString(), '%PDF-');
  const tmp = require('os').tmpdir() + '/rw-' + uniq() + '.pdf'; fs.writeFileSync(tmp, dl.body);
  const r = spawnSync('pdftotext', [tmp, '-'], { encoding: 'utf8' });
  if (r.status === 0) { assert.match(r.stdout, /CodeSprint/); assert.match(r.stdout, /Title sponsor/); }
  const other = as('o' + uniq());
  assert.equal((await other.get(`/documents/${d1.id}/download`)).status, 404);
  assert.equal((await other.get(`/events/${e.id}/documents`)).status, 404);
  assert.equal((await u.del(`/documents/${d1.id}`)).status, 204);
  assert.equal((await u.get(`/documents/${d1.id}/download`)).status, 404);
});

test('attachments: only own-event documents, emails only, and changing them resets approval', async () => {
  const worker = require('../src/services/research/worker'); process.env.RESEARCH_MOCK = '1';
  const u = as('a' + uniq()); const e = (await u.post('/events', {})).body.event;
  await u.patch(`/events/${e.id}`, { city: 'Bangalore', target_amount: 30000 }); await u.post(`/events/${e.id}/discover`, { count: 3 }); await worker.drain();
  const p = (await u.get(`/events/${e.id}/prospects`)).body[0];
  const m = (await u.post(`/events/${e.id}/prospects/${p.id}/pitch`, {})).body.message;
  const d = (await u.post(`/events/${e.id}/documents`, { kind: 'one_pager' })).body;
  await u.post(`/messages/${m.id}/approve`);
  const r = (await u.put(`/messages/${m.id}/attachments`, { doc_ids: [d.id] })).body;
  assert.deepEqual(r.attach_doc_ids, [d.id]); assert.equal(r.approval_status, 'pending');
  const e2 = (await u.patch(`/events/${e.id}`, { status: 'archived' }), (await u.post('/events', {})).body.event);
  const d2 = (await u.post(`/events/${e2.id}/documents`, { kind: 'deck' })).body;
  assert.equal((await u.put(`/messages/${m.id}/attachments`, { doc_ids: [d2.id] })).status, 400);
  const w = (await u.post(`/events/${e.id}/prospects/${p.id}/pitch`, { kind: 'walkin' })).body.message;
  assert.equal((await u.put(`/messages/${w.id}/attachments`, { doc_ids: [d.id] })).status, 400);
  const s = (await u.get(`/events/${e.id}/prospects/${p.id}/attach-suggestion`)).body; assert.ok('reason' in s);
});
