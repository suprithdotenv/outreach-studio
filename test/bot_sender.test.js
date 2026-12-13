// Bot sender: Resend on the platform domain sends for every user. From is always RESEND_FROM_EMAIL;
// the user's name is only the display name; replies go to the user (and to a tagged inbound address when configured).
const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { app, request, api, mkLead, mkMsg } = require('./helpers');


const SECRET = 'whsec_' + Buffer.from('bot-secret').toString('base64');
const realFetch = global.fetch;
let calls = [];
function useResend(on) {
  process.env.RESEND_API_KEY = on ? 're_test_key' : '';
  global.fetch = on ? async (url, opts) => { calls.push(JSON.parse(opts.body)); return { ok: true, status: 200, json: async () => ({ id: `bot_${calls.length}_${Date.now()}` }) }; } : realFetch;
  calls = [];
}
const profile = (over = {}) => api.put('/settings', { sender_name: 'Asha Rao', sender_email: 'asha@club.test', physical_address: '1 College Rd, Bangalore', daily_limit: 200, timezone: 'UTC', reply_to: null, ...over });
async function approved() {
  const lead = await mkLead(); const m = await mkMsg(lead, 'email');
  assert.equal((await api.post(`/messages/${m.id}/approve`)).status, 200);
  return { lead, m };
}
function hook(payload) {
  const body = JSON.stringify(payload); const id = 'b' + Math.random(); const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac('sha256', Buffer.from(SECRET.replace(/^whsec_/, ''), 'base64')).update(`${id}.${ts}.${body}`).digest('base64');
  return request(app).post('/api/webhooks/resend').set({ 'svix-id': id, 'svix-timestamp': String(ts), 'svix-signature': `v1,${sig}`, 'content-type': 'application/json' }).send(body);
}
test.after(() => { useResend(false); process.env.RESEND_INBOUND_EMAIL = ''; process.env.RESEND_FROM_EMAIL = 'outreach@mail.reachwise.test'; });

test('bot sender: From is the platform address, display name is the user, Reply-To is the user', async () => {
  useResend(true); assert.equal((await profile({ sender_name: 'Asha "CEO" <x@evil.test>' })).status, 200);
  const { m } = await approved();
  const r = await api.post(`/messages/${m.id}/send`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(calls[0].from, '"Asha CEO x@evil.test via Reachwise" <outreach@mail.reachwise.test>');
  assert.deepEqual(calls[0].reply_to, ['asha@club.test']);
  const st = await api.get('/email/status');
  assert.equal(st.body.sender.mode, 'bot'); assert.equal(st.body.sender.reply_to, 'asha@club.test');
});

test('bot sender: reply_to setting wins over sender email; the bot address is never used as Reply-To', async () => {
  useResend(true); await profile({ reply_to: 'team@club.test' });
  let { m } = await approved();
  assert.equal((await api.post(`/messages/${m.id}/send`)).status, 200);
  assert.deepEqual(calls[0].reply_to, ['team@club.test']);
  await profile({ sender_email: 'outreach@mail.reachwise.test' }); calls = [];
  ({ m } = await approved());
  const r = await api.post(`/messages/${m.id}/send`);
  assert.equal(r.status, 503); assert.equal(r.body.details.code, 'sender_not_configured'); assert.equal(calls.length, 0);
});

test('bot sender: without RESEND_FROM_EMAIL nothing is sent', async () => {
  useResend(true); await profile(); process.env.RESEND_FROM_EMAIL = '';
  const { m } = await approved();
  const r = await api.post(`/messages/${m.id}/send`);
  process.env.RESEND_FROM_EMAIL = 'outreach@mail.reachwise.test';
  assert.equal(r.status, 503); assert.equal(r.body.details.code, 'sender_not_configured'); assert.equal(calls.length, 0);
  assert.equal((await api.get(`/messages/${m.id}`)).body.send_status === 'sent', false);
});

test('bot sender: tagged inbound Reply-To detects replies only from that lead', async () => {
  process.env.RESEND_WEBHOOK_SECRET = SECRET; process.env.RESEND_INBOUND_EMAIL = 'replies@in.reachwise.test';
  useResend(true); await profile();
  const { lead, m } = await approved();
  assert.equal((await api.post(`/messages/${m.id}/send`)).status, 200);
  const tagged = `replies+${lead.id}@in.reachwise.test`;
  assert.deepEqual(calls[0].reply_to, ['asha@club.test', tagged]);
  // someone else writing to the tagged address is ignored
  await hook({ type: 'email.received', data: { from: 'stranger@other.test', to: [tagged], text: 'hi' } });
  assert.notEqual((await api.get(`/leads/${lead.id}`)).body.status, 'replied');
  // a tag on a different inbound address is ignored
  await hook({ type: 'email.received', data: { from: lead.email, to: [`replies+${lead.id}@evil.test`], text: 'hi' } });
  assert.notEqual((await api.get(`/leads/${lead.id}`)).body.status, 'replied');
  // the lead itself replying is attributed
  await hook({ type: 'email.received', data: { from: `Sponsor <${lead.email}>`, to: [`Replies <${tagged}>`], text: 'Interested' } });
  assert.equal((await api.get(`/leads/${lead.id}`)).body.status, 'replied');
});
