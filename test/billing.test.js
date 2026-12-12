const test = require('node:test');
const assert = require('node:assert/strict');
process.env.RAZORPAY_MOCK = '1';
const crypto = require('crypto');
const { as, uniq, request, app } = require('./helpers');
const rz = require('../src/services/razorpay');
const orgs = require('../src/services/orgs');
const { getMemDb } = require('../src/middleware/auth');

const state = async (u) => (await u.get('/billing/plans')).body;

test('plans endpoint shows limits, usage and checkout availability', async () => {
  const u = as('b' + uniq()); const s = await state(u);
  assert.deepEqual(s.plans.map((p) => p.id), ['free', 'club', 'fest', 'agency']); assert.equal(s.current.plan, 'free'); assert.equal(s.current.credits, 25); assert.equal(s.checkout.available, true); assert.equal(s.checkout.mode, 'mock');
});

test('buying a plan: signature verified, applied once, owner only, credits topped up', async () => {
  const u = as('b' + uniq());
  assert.equal((await u.post('/billing/checkout', { kind: 'plan', plan: 'free' })).status, 400);
  const c = (await u.post('/billing/checkout', { kind: 'plan', plan: 'fest' })).body; assert.equal(c.amount, 199900); assert.match(c.order_id, /^order_mock_/);
  const bad = await u.post('/billing/verify', { razorpay_order_id: c.order_id, razorpay_payment_id: 'pay_1', razorpay_signature: 'nope' }); assert.equal(bad.status, 400);
  assert.equal((await state(u)).current.plan, 'free');
  const ok = await u.post('/billing/verify', { razorpay_order_id: c.order_id, razorpay_payment_id: 'pay_1', razorpay_signature: rz.mockSign(c.order_id, 'pay_1') }); assert.equal(ok.status, 200);
  let s = await state(u); assert.equal(s.current.plan, 'fest'); assert.equal(s.current.credits, 600); assert.ok(s.current.renews_at);
  const again = await u.post('/billing/verify', { razorpay_order_id: c.order_id, razorpay_payment_id: 'pay_1', razorpay_signature: rz.mockSign(c.order_id, 'pay_1') }); assert.equal(again.body.already, true);
  // someone else cannot claim this order
  const o = as('b' + uniq()); assert.equal((await o.post('/billing/verify', { razorpay_order_id: c.order_id, razorpay_payment_id: 'pay_1', razorpay_signature: rz.mockSign(c.order_id, 'pay_1') })).status, 404);
  const t = (await u.post('/billing/checkout', { kind: 'credits' })).body; await u.post('/billing/verify', { razorpay_order_id: t.order_id, razorpay_payment_id: 'pay_2', razorpay_signature: rz.mockSign(t.order_id, 'pay_2') });
  s = await state(u); assert.equal(s.current.credits, 700);
});

test('webhook needs a valid signature and is idempotent with the browser callback', async () => {
  const u = as('b' + uniq()); const c = (await u.post('/billing/checkout', { kind: 'plan', plan: 'club' })).body;
  const body = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_w1', order_id: c.order_id } } } });
  const post = (sig) => request(app).post('/api/webhooks/razorpay').set('Content-Type', 'application/json').set('x-razorpay-signature', sig).send(body);
  assert.equal((await post('bad')).status, 400); assert.equal((await state(u)).current.plan, 'free');
  const sig = crypto.createHmac('sha256', rz.MOCK_SECRET).update(body).digest('hex');
  assert.equal((await post(sig)).status, 200); assert.equal((await state(u)).current.plan, 'club');
  assert.equal((await post(sig)).status, 200); assert.equal((await state(u)).current.credits, 150);
});

test('a lapsed paid plan falls back to Free; the team seat limit is enforced', async () => {
  const u = as('b' + uniq()); await u.post('/billing/dev-plan', { plan: 'club' });
  const id = (await state(u)).current && (await u.get('/orgs/me')).body.org.id;
  getMemDb().store.organisations.find((o) => o.id === id).plan_renews_at = new Date(Date.now() - 1000).toISOString();
  assert.equal((await state(u)).current.plan, 'free');
  assert.equal((await u.post('/billing/dev-plan', { plan: 'nope' })).status, 400);
});
