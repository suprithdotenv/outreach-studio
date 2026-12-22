const test = require('node:test');
const assert = require('node:assert/strict');
const { api } = require('./helpers');
const { sanitize } = require('../src/services/discovery/webSearch');

test('web-search results are sanitized: evidence page required, no guessed emails, linkedin url validated, deduped', () => {
  const out = sanitize([
    { name: 'Ada Lovelace', job_title: 'CTO', company: 'Acme', evidence_url: 'https://acme.example/team', linkedin_url: 'https://www.linkedin.com/in/ada/', email: 'ada@acme.example' },
    { name: 'No Evidence', evidence_url: null },
    { name: 'Http Only', evidence_url: 'http://insecure.example/x' },
    { name: 'Bad Link', evidence_url: 'https://x.example/a', linkedin_url: 'https://evil.example/in/bad' },
    { name: 'Ada Lovelace', company: 'Acme', evidence_url: 'https://acme.example/team', linkedin_url: 'https://www.linkedin.com/in/ada' },
  ], 10);
  assert.equal(out.length, 2);
  assert.equal(out[0].linkedin_url, 'https://www.linkedin.com/in/ada/');
  assert.equal(out[0].email, undefined);
  assert.equal(out[1].name, 'Bad Link'); assert.equal(out[1].linkedin_url, null);
});

test('search is refused when no search-capable AI is configured', async () => {
  const st = await api.get('/discover/status');
  assert.equal(st.body.can_search, false);
  const r = await api.post('/discover/search', { icp: { description: 'founders' } });
  assert.equal(r.status, 503); assert.equal(r.body.details.code, 'search_unavailable');
});

test('accept adds deduped, scored leads with provenance and bulk LinkedIn drafts within the note limit', async () => {
  const cands = [
    { name: 'Grace Hopper', job_title: 'Rear Admiral', company: 'Navy', location: 'US', linkedin_url: 'https://www.linkedin.com/in/grace-h/', evidence_url: 'https://navy.example/grace', evidence_note: 'Listed on page' },
    { name: 'Alan Turing', job_title: 'Mathematician', company: 'Bletchley', evidence_url: 'https://bp.example/alan' },
  ];
  let r = await api.post('/discover/accept', { candidates: cands, campaign_name: 'Disc test', icp: { job_title: 'Admiral', description: 'pioneers' }, draft: { context: 'I admire their work' } });
  assert.equal(r.status, 201);
  assert.equal(r.body.added.length, 2); assert.equal(r.body.drafts, 2);
  assert.equal(r.body.added[0].source, 'web_search'); assert.equal(r.body.added[0].evidence_url, 'https://navy.example/grace');
  const msgs = (await api.get('/messages?status=pending')).body.filter((m) => m.campaign_id === r.body.campaign.id);
  assert.equal(msgs.length, 2); assert.ok(msgs.every((m) => m.channel === 'linkedin' && m.body.length <= 200 && m.approval_status === 'pending'));
  r = await api.post('/discover/accept', { candidates: cands, campaign_id: r.body.campaign.id });
  assert.equal(r.body.added.length, 0); assert.equal(r.body.skipped.length, 2);
  assert.equal((await api.post('/discover/accept', { candidates: [] })).status, 400);
});
