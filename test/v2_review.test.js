// Regression tests for the v2 review findings (S1-S12 and nits).
const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { app, request, api, mkLead, mkMsg } = require('./helpers');
const { getMemDb } = require('../src/middleware/auth');

const store = () => getMemDb().store;
const ME = '00000000-0000-4000-8000-000000000001';
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const WEBHOOK_SECRET = 'whsec_' + Buffer.from('review-secret').toString('base64');

const realFetch = global.fetch;
let calls = [];
function useResend(on) {
  process.env.RESEND_API_KEY = on ? 're_test_key' : '';
  global.fetch = on ? async (url, opts) => {
    calls.push({ url, body: JSON.parse(opts.body) });
    return { ok: true, status: 200, json: async () => ({ id: `rv_${calls.length}_${Date.now()}` }) };
  } : realFetch;
  calls = [];
}
async function profile(over = {}) {
  const r = await api.put('/settings', { sender_name: 'Sam Sender', sender_email: 'sam@example.com', physical_address: '1 Main St, Springfield', daily_limit: 200, timezone: 'UTC', ...over });
  assert.equal(r.status, 200, JSON.stringify(r.body));
}
async function approved(lead, channel = 'email') {
  const m = await mkMsg(lead, channel);
  const r = await api.post(`/messages/${m.id}/approve`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}
function sign(body, id = 'm1') {
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac('sha256', Buffer.from(WEBHOOK_SECRET.replace(/^whsec_/, ''), 'base64')).update(`${id}.${ts}.${body}`).digest('base64');
  return { 'svix-id': id, 'svix-timestamp': String(ts), 'svix-signature': `v1,${sig}`, 'content-type': 'application/json' };
}
const hook = (payload) => { const body = JSON.stringify(payload); return request(app).post('/api/webhooks/resend').set(sign(body, 'm' + Math.random())).send(body); };

// ---------- S1 ----------
test('S1: do_not_contact lead keeps status and suppression through stage move, reply logging and webhook', async () => {
  process.env.RESEND_WEBHOOK_SECRET = WEBHOOK_SECRET;
  const lead = await mkLead();
  assert.equal((await api.put(`/leads/${lead.id}`, { status: 'do_not_contact' })).status, 200);
  const supp = () => store().suppressions.filter((s) => s.email === lead.email && s.user_id === ME);
  assert.equal(supp().length, 1);

  const moved = await api.patch(`/leads/${lead.id}/stage`, { stage: 'replied' });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.status, 'do_not_contact'); assert.equal(moved.body.pipeline_stage, 'replied');
  assert.equal((await api.post(`/leads/${lead.id}/replied`, { content: 'hello' })).body.status, 'do_not_contact');
  assert.equal(supp().length, 1);

  // inbound webhook: lead was emailed earlier, then went DNC; reply must not lift it
  const l2 = await mkLead(); const m = await approved(l2);
  useResend(true); await profile();
  assert.equal((await api.post(`/messages/${m.id}/send`)).status, 200);
  assert.equal((await api.put(`/leads/${l2.id}`, { status: 'do_not_contact' })).status, 200);
  const pid = store().generated_messages.find((x) => x.id === m.id).provider_message_id;
  assert.equal((await hook({ type: 'email.received', data: { from: l2.email, text: 'hi', in_reply_to: `<${pid}@resend.dev>` } })).status, 200);
  const after = (await api.get(`/leads/${l2.id}`)).body;
  assert.equal(after.status, 'do_not_contact');
  assert.equal(store().suppressions.filter((s) => s.email === l2.email).length, 1);
  assert.ok((await api.get('/replies')).body.some((r) => r.lead_id === l2.id)); // still logged
  useResend(false);
});

test('S1: unsubscribed lead cannot be re-enabled; explicit PUT lifts plain do_not_contact only', async () => {
  const lead = await mkLead();
  store().leads.find((l) => l.id === lead.id).unsubscribed_at = new Date().toISOString();
  assert.equal((await api.put(`/leads/${lead.id}`, { status: 'qualified' })).status, 409);
  assert.equal((await api.patch(`/leads/${lead.id}/stage`, { stage: 'replied' })).body.status, 'new');
  assert.ok((await api.post('/leads/bulk', { ids: [lead.id], action: 'status', status: 'qualified' })).body.skipped.some((s) => s.reason === 'unsubscribed'));

  const d = await mkLead();
  await api.put(`/leads/${d.id}`, { status: 'do_not_contact' });
  assert.ok((await api.post('/leads/bulk', { ids: [d.id], action: 'status', status: 'qualified' })).body.skipped.some((s) => s.reason === 'do_not_contact'));
  assert.equal((await api.put(`/leads/${d.id}`, { status: 'qualified' })).status, 200); // explicit lift
  assert.equal(store().suppressions.filter((s) => s.email === d.email).length, 0);
});

test('S1: CSV update-import never changes status of an existing lead', async () => {
  const lead = await mkLead(); await api.put(`/leads/${lead.id}`, { status: 'do_not_contact' });
  const r = await api.post('/leads/import', { rows: [{ name: 'New Name', email: lead.email, status: 'new' }], onDuplicate: 'update' });
  assert.equal(r.status, 200);
  const l = (await api.get(`/leads/${lead.id}`)).body;
  assert.equal(l.name, 'New Name'); assert.equal(l.status, 'do_not_contact');
});

// ---------- S2 / S10 / nits: SQL ----------
test('S2: schema.sql does not create the v1 unique index and both SQL files carry the same compliance block', () => {
  const schema = read('supabase', 'schema.sql'); const mig = read('supabase', 'migrations', '002_v2.sql');
  assert.doesNotMatch(schema, /create\s+unique\s+index[^;]*messages_lead_channel_uq\b/i);
  assert.match(schema, /drop index if exists public\.messages_lead_channel_uq/);
  assert.match(mig, /drop index if exists public\.messages_lead_channel_uq/);
  for (const sql of [schema, mig]) {
    assert.match(sql, /grant select, insert, update, delete on public\.sequence_steps, public\.enrollments, public\.suppressions to authenticated/);
    assert.match(sql, /create policy suppressions_insert[\s\S]*reason in \('do_not_contact','bounce'\)/);
    assert.match(sql, /create policy suppressions_delete[\s\S]*reason in \('do_not_contact','bounce'\)/);
    assert.doesNotMatch(sql, /create policy suppressions_own/);
    assert.match(sql, /protect_unsubscribed/); assert.match(sql, /protect_suppressions/);
    assert.match(sql, /old\.reason in \('unsubscribe','complaint'\)/);
    assert.match(sql, /drop trigger if exists protect_unsubscribed/); assert.match(sql, /drop trigger if exists protect_suppressions/);
  }
  assert.match(read('README.md'), /Fresh database[\s\S]*schema\.sql[\s\S]*Existing v1 database[\s\S]*002_v2\.sql/);
});

// ---------- S3 ----------
test('S3: queued sends can be reclaimed after 15 minutes; fresh queued is refused; reset-send works', async () => {
  useResend(true); await profile();
  const lead = await mkLead(); const m = await approved(lead);
  const row = () => store().generated_messages.find((x) => x.id === m.id);
  row().send_status = 'queued'; row().updated_at = new Date().toISOString();
  let r = await api.post(`/messages/${m.id}/send`);
  assert.equal(r.status, 409); assert.equal(calls.length, 0);
  row().updated_at = new Date(Date.now() - 20 * 60 * 1000).toISOString();
  r = await api.post(`/messages/${m.id}/send`);
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(calls.length, 1);

  const l2 = await mkLead(); const m2 = await approved(l2);
  store().generated_messages.find((x) => x.id === m2.id).send_status = 'queued';
  const reset = await api.post(`/messages/${m2.id}/reset-send`);
  assert.equal(reset.status, 200); assert.equal(reset.body.send_status, 'failed'); assert.match(reset.body.error, /duplicate/i);
  assert.equal((await api.post(`/messages/${m2.id}/reset-send`)).status, 409); // no longer queued
  assert.equal((await api.post(`/messages/${m2.id}/send`)).status, 200);
  useResend(false);
});

test('S3: review queue UI has a reset-stuck-send action with a duplicate warning', () => {
  const q = read('public', 'app', 'views', 'queue.js');
  assert.match(q, /reset-send/); assert.match(q, /duplicate/i);
});

// ---------- S4 ----------
test('S4: templates never produce a double period; name placeholder is filled at generation', async () => {
  const { initial, followUp } = require('../src/services/templates');
  const t = initial({ lead: { name: 'Ann Lee', company: 'Acme Inc.', job_title: 'VP Sales.', industry: 'SaaS.' }, campaign: null, channel: 'email' });
  assert.doesNotMatch(t.body, /\.\./); assert.doesNotMatch(t.subject, /\.$/);
  assert.match(t.body, /you're VP Sales at Acme Inc in SaaS\./);
  assert.ok(followUp({ lead: { name: 'A' }, channel: 'email', previous: null }).body.includes('[Your name]'));

  await profile({ sender_name: 'Sam Sender' });
  const lead = await mkLead();
  const m = await mkMsg(lead, 'linkedin');
  assert.match(m.body, /Sam Sender/); assert.doesNotMatch(m.body, /\[Your name\]/);
  const q = (await api.get('/queue')).body.find((x) => x.id === m.id);
  assert.doesNotMatch(q.body, /\[Your name\]/);
  // follow-up (generated after a send) is filled too
  await api.post(`/messages/${m.id}/approve`); await api.post(`/messages/${m.id}/mark-sent`);
  const f = await api.post('/followups/generate', { lead_id: lead.id });
  assert.equal(f.status, 201, JSON.stringify(f.body));
  assert.match(f.body.suggested_message, /Sam Sender/); assert.doesNotMatch(f.body.suggested_message, /\[Your name\]/);
});

test('S4: fillPlaceholders falls back to full_name and keeps "$&" literal; renderEmail too', () => {
  const { fillPlaceholders, hasPlaceholder } = require('../src/services/placeholders');
  assert.equal(fillPlaceholders('Hi\n[Your name]', { sender_name: null, full_name: 'Full Name' }), 'Hi\nFull Name');
  assert.equal(fillPlaceholders('[Your name]', { sender_name: 'A$&B $1 $$' }), 'A$&B $1 $$');
  assert.equal(fillPlaceholders('[Your name]', {}), '[Your name]');
  assert.ok(hasPlaceholder('see [Company]')); assert.ok(!hasPlaceholder('plain text'));
  const { renderEmail } = require('../src/services/sequencer');
  const out = renderEmail({ body: 'Hi\n[Your name]' }, { id: ME, user_id: ME }, { sender_name: 'Q$&Q', physical_address: '1 St' });
  assert.match(out.text, /Q\$&Q/); assert.doesNotMatch(out.text, /\[Your name\]/);
});

test('S4: send guard rejects leftover placeholders (placeholder_unresolved)', async () => {
  useResend(true); await profile();
  const lead = await mkLead(); const m = await mkMsg(lead, 'email');
  const e = await api.put(`/messages/${m.id}`, { subject: 'Hello there', body: 'Hi, I wanted to talk about [Company] and your plans.\n\nBest,\nSam' });
  assert.equal(e.status, 200, JSON.stringify(e.body));
  assert.equal((await api.post(`/messages/${m.id}/approve`)).status, 200);
  const r = await api.post(`/messages/${m.id}/send`);
  assert.equal(r.status, 400); assert.equal(r.body.details.code, 'placeholder_unresolved'); assert.equal(calls.length, 0);
  assert.equal((await api.post(`/messages/${m.id}/mark-sent`)).status, 400); // mailto confirm path is guarded too
  useResend(false);
});

// ---------- S5 ----------
test('S5: webhook attribution never crosses users and the address fallback requires the owner address', async () => {
  process.env.RESEND_WEBHOOK_SECRET = WEBHOOK_SECRET;
  useResend(true); await profile({ sender_email: 'sam@example.com', reply_to: null });
  const mine = await mkLead(); const m = await approved(mine);
  assert.equal((await api.post(`/messages/${m.id}/send`)).status, 200);
  useResend(false);

  // another user's lead, with a sent message and its own profile
  const OTHER = '00000000-0000-4000-8000-0000000000bb';
  const s = store(); const now = new Date().toISOString();
  s.profiles.push({ id: OTHER, sender_email: 'other@example.com', reply_to: null, created_at: now, updated_at: now });
  const otherLead = { id: crypto.randomUUID(), user_id: OTHER, name: 'Zed', email: `zed${Date.now()}@example.com`, status: 'contacted', pipeline_stage: 'contacted', unsubscribed_at: null, created_at: now, updated_at: now };
  s.leads.push(otherLead);
  s.generated_messages.push({ id: crypto.randomUUID(), user_id: OTHER, lead_id: otherLead.id, channel: 'email', approval_status: 'sent', provider_message_id: 'other_pid_1', sent_at: now, created_at: now, updated_at: now });

  // addressed to MY sender address but from the other user's lead: no cross-user match
  await hook({ type: 'email.received', data: { from: otherLead.email, to: ['sam@example.com'], text: 'x' } });
  assert.equal(s.leads.find((l) => l.id === otherLead.id).status, 'contacted');
  // unknown recipient address: fallback must not guess
  await hook({ type: 'email.received', data: { from: mine.email, to: ['nobody@example.com'], text: 'x' } });
  assert.equal((await api.get(`/leads/${mine.id}`)).body.status, 'contacted');
  // ambiguous owner: two users share the same sender address -> no guess
  s.profiles.push({ id: crypto.randomUUID(), sender_email: 'sam@example.com', created_at: now, updated_at: now });
  await hook({ type: 'email.received', data: { from: mine.email, to: ['sam@example.com'], text: 'x' } });
  assert.equal((await api.get(`/leads/${mine.id}`)).body.status, 'contacted');
  s.profiles.pop();
  // addressed to my sender address, from my lead: attributed
  await hook({ type: 'email.received', data: { from: `Lead <${mine.email}>`, to: 'Sam <sam@example.com>', text: 'yes' } });
  assert.equal((await api.get(`/leads/${mine.id}`)).body.status, 'replied');
  // reference to the other user's provider id from an unrelated sender still resolves to that owner only (their lead)
  await hook({ type: 'email.received', data: { from: 'someone@else.com', in_reply_to: '<other_pid_1@resend.dev>', text: 'hi' } });
  assert.equal(s.leads.find((l) => l.id === otherLead.id).status, 'replied');
  assert.equal(s.leads.find((l) => l.user_id === ME && l.id !== mine.id && l.status === 'replied'), undefined);
});

test('S5: webhook no longer does a global 1000-row scan', () => {
  const src = read('src', 'routes', 'webhooks.js');
  assert.doesNotMatch(src, /limit\(1000\)/);
  assert.match(src, /\.in\('provider_message_id'/);
});

// ---------- S6 ----------
test('S6: vercel.json sets static security headers and excludes /u and /api', () => {
  const v = JSON.parse(read('vercel.json'));
  const h = v.headers.find((x) => /^\/\(/.test(x.source));
  assert.ok(h, 'headers block for all paths');
  const m = Object.fromEntries(h.headers.map((x) => [x.key, x.value]));
  for (const d of ["script-src 'self'", "style-src 'self'", 'connect-src \'self\' https://*.supabase.co', "img-src 'self' data:", "frame-ancestors 'none'"]) assert.ok(m['Content-Security-Policy'].includes(d), d);
  assert.equal(m['X-Content-Type-Options'], 'nosniff'); assert.equal(m['X-Frame-Options'], 'DENY');
  for (const k of ['Strict-Transport-Security', 'Referrer-Policy', 'Permissions-Policy']) assert.ok(m[k], k);
  assert.match(h.source, /\?!u\//); // the unsubscribe page keeps its own relaxed CSP
  assert.match(h.source, /api\//);
});

test('S6: /u page still sets its own CSP with inline style allowed; Express headers remain', async () => {
  const r = await request(app).get('/u/not-a-token');
  assert.match(r.headers['content-security-policy'], /style-src 'unsafe-inline'/);
  assert.equal(r.headers['x-frame-options'], 'DENY');
});

// ---------- S7 ----------
test('S7: UNSUB_SECRET default exists only in dev mode', () => {
  const config = require('../src/config'); const unsub = require('../src/services/unsub');
  const saved = { s: process.env.UNSUB_SECRET, d: process.env.DEV_MODE };
  try {
    delete process.env.UNSUB_SECRET;
    assert.ok(config.unsubSecret); assert.ok(unsub.configured()); // DEV_MODE=1 in tests
    process.env.DEV_MODE = '';
    assert.equal(config.unsubSecret, ''); assert.equal(unsub.configured(), false);
    assert.equal(unsub.verify('a.b'), null);
    process.env.UNSUB_SECRET = 'real-secret'; assert.equal(config.unsubSecret, 'real-secret');
  } finally {
    if (saved.s === undefined) delete process.env.UNSUB_SECRET; else process.env.UNSUB_SECRET = saved.s;
    process.env.DEV_MODE = saved.d;
  }
});

test('S7: send guard returns unsub_not_configured when the secret is missing', async () => {
  const sequencer = require('../src/services/sequencer');
  const lead = await mkLead(); const m = await approved(lead); await profile();
  const config = require('../src/config');
  const desc = Object.getOwnPropertyDescriptor(config, 'unsubSecret');
  Object.defineProperty(config, 'unsubSecret', { get: () => '', configurable: true });
  try {
    const row = store().generated_messages.find((x) => x.id === m.id);
    const out = await sequencer.guard(getMemDb().forUser(ME), ME, row, { lead: { ...lead, user_id: ME }, profile: (await api.get('/settings')).body, enrollment: null, campaign: null }, { now: new Date(), enforceWindow: false });
    assert.equal(out.code, 'unsub_not_configured');
  } finally { Object.defineProperty(config, 'unsubSecret', desc); }
});

// ---------- S8 ----------
test('S8: cron default cap raised; campaign editor warns about send window vs daily cron', () => {
  assert.match(read('src', 'services', 'sequencer.js'), /cap = 100, budgetMs = 20000/);
  assert.match(read('public', 'app', 'views', 'campaignEditor.js'), /send_window_start != null[\s\S]{0,400}once a day/);
  assert.match(read('README.md'), /Send windows vs the daily cron/);
});

// ---------- S11 ----------
test('S11: PUT steps upserts (ids stable) and trims extra steps', async () => {
  const camp = (await api.post('/campaigns', { name: 'Upsert' })).body;
  const first = (await api.put(`/campaigns/${camp.id}/steps`, { steps: [{}, { delay_days: 2 }, { delay_days: 3 }] })).body;
  assert.equal(first.length, 3);
  const second = (await api.put(`/campaigns/${camp.id}/steps`, { steps: [{ body_hint: 'one' }, { delay_days: 5 }] })).body;
  assert.deepEqual(second.map((s) => [s.step_no, s.delay_days]), [[1, 0], [2, 5]]);
  assert.equal(second[0].id, first[0].id); assert.equal(second[1].id, first[1].id);
  const list = (await api.get(`/campaigns/${camp.id}/steps`)).body;
  assert.equal(list.length, 2); assert.equal(list[0].body_hint, 'one');
});

// ---------- S12 ----------
test('S12: campaign message-stats aggregates server-side; editor and board no longer download everything', async () => {
  const camp = (await api.post('/campaigns', { name: 'Stats', offer: 'x.' })).body;
  await api.put(`/campaigns/${camp.id}/steps`, { steps: [{}, { delay_days: 2 }] });
  const a = await mkLead(); const b = await mkLead();
  await api.post(`/campaigns/${camp.id}/enroll`, { leadIds: [a.id, b.id] });
  assert.equal((await api.post(`/campaigns/${camp.id}/generate`)).body.created, 4);
  const stats = (await api.get(`/campaigns/${camp.id}/message-stats`)).body;
  assert.equal(stats.reduce((n, s) => n + s.count, 0), 4);
  assert.deepEqual(stats.filter((s) => s.step_no === 1 && s.approval_status === 'pending').map((s) => s.count), [2]);
  assert.equal((await api.get('/campaigns/not-a-uuid/message-stats')).status, 400);
  const ed = read('public', 'app', 'views', 'campaignEditor.js');
  assert.match(ed, /message-stats/); assert.doesNotMatch(ed, /api\.get\('\/messages'\)/);
  const pl = read('public', 'app', 'views', 'pipeline.js');
  assert.doesNotMatch(pl, /api\.get\('\/leads\?sort=position'\)/); assert.match(pl, /page_size/); assert.match(pl, /data-more/);
  assert.match(pl, /col\(stage\)\.filter/); // drop index is computed against the visible neighbours
});

// ---------- nits ----------
test('nit: follow-ups respect suppression and unsubscribed leads', async () => {
  await profile();
  const lead = await mkLead(); const m = await approved(lead, 'linkedin');
  await api.post(`/messages/${m.id}/mark-sent`);
  const f = await api.post('/followups/generate', { lead_id: lead.id }); assert.equal(f.status, 201);
  // suppressed address (not DNC status) blocks mark-sent and skips the follow-up
  assert.equal((await api.post('/suppressions', { email: lead.email, reason: 'bounce' })).status, 201);
  const r = await api.post(`/followups/${f.body.id}/mark-sent`);
  assert.equal(r.status, 409);
  assert.equal(store().follow_ups.find((x) => x.id === f.body.id).status, 'skipped');
  // unsubscribed lead cannot get a new follow-up
  const l2 = await mkLead(); await api.post(`/messages/${(await approved(l2, 'linkedin')).id}/mark-sent`);
  store().leads.find((l) => l.id === l2.id).unsubscribed_at = new Date().toISOString();
  assert.equal((await api.post('/followups/generate', { lead_id: l2.id })).status, 409);
  const l3 = await mkLead(); await api.post(`/messages/${(await approved(l3, 'linkedin')).id}/mark-sent`);
  await api.post('/suppressions', { email: l3.email, reason: 'do_not_contact' });
  assert.equal((await api.post('/followups/generate', { lead_id: l3.id })).status, 409);
});

test('nit: one-off email is refused while the lead is in an active sequence', async () => {
  const camp = (await api.post('/campaigns', { name: 'Dup' })).body;
  await api.put(`/campaigns/${camp.id}/steps`, { steps: [{}] });
  const lead = await mkLead();
  await api.post(`/campaigns/${camp.id}/enroll`, { leadIds: [lead.id] });
  const r = await api.post('/messages/generate', { lead_id: lead.id, channel: 'email' });
  assert.equal(r.status, 409); assert.equal(r.body.details.code, 'in_sequence');
  assert.equal((await api.post('/messages/generate', { lead_id: lead.id, channel: 'linkedin' })).status, 201);
});

test('nit: CSV import accepts bodies above 1 MB (escaped quotes) but other routes keep the 1 MB limit', async () => {
  const csv = 'name,email,company\n' + Array.from({ length: 6000 }, (_, i) => `"N ""${i}""",big${i}@example.com,"${'Acme "x" '.repeat(14)}"`).join('\n');
  assert.ok(Buffer.byteLength(JSON.stringify({ csv })) > 1024 * 1024);
  assert.notEqual((await api.post('/leads/import/preview', { csv })).status, 413);
  const big = 'x'.repeat(1.2 * 1024 * 1024);
  assert.equal((await api.post('/leads', { name: big })).status, 413);
});

test('nit: theme toggle shows both icons on landing/auth pages, switched by CSS; themechange bubbles', () => {
  for (const f of ['index.html', 'auth.html']) {
    const html = read('public', f);
    assert.match(html, /data-cls="ico-moon"/); assert.match(html, /data-cls="ico-sun"/);
  }
  assert.match(read('public', 'css', 'base.css'), /\.ico-sun[\s\S]*\.ico-moon/);
  assert.match(read('public', 'js', 'theme.js'), /bubbles: true/);
});
