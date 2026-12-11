const { test } = require('node:test');
const assert = require('node:assert');
const { app, request, api, mkLead } = require('./helpers');

test('public endpoints work without token', async () => {
  assert.equal((await request(app).get('/api/health')).status, 200);
  const c = await request(app).get('/api/config');
  assert.equal(c.status, 200);
  assert.ok(!JSON.stringify(c.body).toLowerCase().includes('service'));
  assert.equal((await request(app).get('/')).status, 200);
});

test('401 without token on protected routes', async () => {
  for (const p of ['/leads', '/dashboard', '/messages', '/followups', '/campaigns']) {
    assert.equal((await request(app).get('/api' + p)).status, 401, p);
  }
  assert.equal((await request(app).post('/api/leads').send({ name: 'x' })).status, 401);
  assert.equal((await request(app).get('/api/leads').set('Authorization', 'Basic abc')).status, 401);
});

test('explicit DEV_MODE=1: any bearer token is accepted (dev only)', async () => {
  const r = await request(app).get('/api/leads').set('Authorization', 'Bearer totally-bogus');
  assert.equal(r.status, 200);
  assert.equal((await request(app).get('/api/config')).body.devMode, true);
});

test('without DEV_MODE and without Supabase config, /api returns 503 (health/config stay open)', async () => {
  const saved = { d: process.env.DEV_MODE, v: process.env.VERCEL };
  delete process.env.DEV_MODE;
  try {
    assert.equal((await request(app).get('/api/leads').set('Authorization', 'Bearer x')).status, 503);
    assert.equal((await request(app).get('/api/health')).status, 200);
    const c = await request(app).get('/api/config');
    assert.equal(c.status, 200); assert.equal(c.body.devMode, false);
    // never allowed on Vercel/production even with DEV_MODE=1
    process.env.DEV_MODE = '1'; process.env.VERCEL = '1';
    assert.equal((await request(app).get('/api/leads').set('Authorization', 'Bearer x')).status, 503);
  } finally {
    if (saved.d === undefined) delete process.env.DEV_MODE; else process.env.DEV_MODE = saved.d;
    if (saved.v === undefined) delete process.env.VERCEL; else process.env.VERCEL = saved.v;
  }
});

test('security headers incl. CSP are set', async () => {
  const r = await request(app).get('/api/health');
  assert.match(r.headers['content-security-policy'], /default-src 'self'/);
  assert.equal(r.headers['x-frame-options'], 'DENY');
});

test('lead CRUD', async () => {
  const lead = await mkLead({ name: 'Crud Person' });
  assert.equal(lead.status, 'new');
  assert.equal((await api.get(`/leads/${lead.id}`)).body.name, 'Crud Person');
  assert.ok((await api.get('/leads')).body.some((l) => l.id === lead.id));
  const u = await api.put(`/leads/${lead.id}`, { company: 'NewCo' });
  assert.equal(u.status, 200); assert.equal(u.body.company, 'NewCo');
  assert.equal((await api.del(`/leads/${lead.id}`)).status, 204);
  assert.equal((await api.get(`/leads/${lead.id}`)).status, 404);
});

test('400 on bad input', async () => {
  assert.equal((await api.post('/leads', {})).status, 400);
  assert.equal((await api.post('/leads', { name: 'X', email: 'not-an-email' })).status, 400);
  assert.equal((await api.post('/leads', { name: 'X', status: 'bogus' })).status, 400);
  assert.equal((await api.post('/leads', { name: 'X', linkedin_url: 'http://evil.com/x' })).status, 400);
  assert.equal((await api.get('/leads/not-a-uuid')).status, 400);
  assert.equal((await api.get('/leads?status=zzz')).status, 400);
  assert.equal((await api.post('/messages/generate', { lead_id: 'x', channel: 'email' })).status, 400);
  const lead = await mkLead();
  assert.equal((await api.post('/messages/generate', { lead_id: lead.id, channel: 'sms' })).status, 400);
  const bad = await request(require('../src/server')).post('/api/leads').set('Authorization', 'Bearer t')
    .set('Content-Type', 'application/json').send('{bad');
  assert.equal(bad.status, 400);
  assert.equal((await api.post('/campaigns', {})).status, 400);
});

test('duplicate email rejected (case-insensitive)', async () => {
  const email = `dup${Date.now()}@example.com`;
  assert.equal((await api.post('/leads', { name: 'A', email })).status, 201);
  const r = await api.post('/leads', { name: 'B', email: email.toUpperCase() });
  assert.ok([400, 409].includes(r.status), `status ${r.status}`);
});

test('CSV import adds valid rows and reports bad rows', async () => {
  const t = Date.now();
  const csv = `name,email,company\nGood One,g1${t}@example.com,Co\n,missing@example.com,Co\nBad Email,nope,Co\nGood Two,g2${t}@example.com,Co\nDup,g1${t}@example.com,Co\n`;
  const r = await api.post('/leads/import', { csv });
  assert.equal(r.status, 200);
  assert.equal(r.body.imported, 2);
  assert.equal(r.body.failed, 2);
  assert.equal(r.body.skipped, 1); // in-file duplicate is skipped, not an error
  assert.deepEqual(r.body.errors.map((e) => e.line).sort(), [3, 4]);
  assert.equal((await api.post('/leads/import', { csv: '' })).status, 400);
  assert.equal((await api.post('/leads/import', { csv: 'foo,bar\n1,2' })).status, 400);
});

test('XSS payload is stored verbatim as data (escaping is a frontend concern)', async () => {
  const p = '<img src=x onerror=alert(1)>';
  const l = await mkLead({ name: p });
  assert.equal(l.name, p);
  const r = await api.get('/leads');
  assert.equal(r.type, 'application/json');
});

test('frontend escapes user content (static check)', () => {
  const fs = require('fs'); const path = require('path');
  const pub = path.join(__dirname, '..', 'public', 'app');
  assert.match(fs.readFileSync(path.join(pub, 'api.js'), 'utf8'), /export function esc/);
  assert.match(fs.readFileSync(path.join(pub, 'ui.js'), 'utf8'), /esc\(v\)/);
});
