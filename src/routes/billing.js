// Plans, credits and checkout. Razorpay runs in TEST mode only. Plan and credits are changed only here, by the server, after a verified payment
// (the client can never write them: see the protect_org_billing trigger). In dev mode the plan can also be switched manually.
const express = require('express');
const { HttpError, wrap, must } = require('../http');
const config = require('../config');
const orgs = require('../services/orgs');
const plans = require('../services/plans');
const razorpay = require('../services/razorpay');
const credits = require('../services/credits');
const { adminDb } = require('../admin');

const router = express.Router();     // authenticated
const hook = express.Router();       // webhook (signature-authenticated)
const DAYS = { month: 31, semester: 120 };

router.get('/plans', wrap(async (req, res) => {
  const org = await orgs.current(req);
  const [evs, mem] = await Promise.all([req.db.from('events').select('id,status').eq('org_id', org.id), req.db.from('org_members').select('user_id').eq('org_id', org.id)]);
  const rz = razorpay.status();
  res.json({ plans: plans.publicPlans(), topup: plans.TOPUP, current: { plan: org.plan, credits: org.credits, renews_at: org.plan_renews_at, role: org.role, events: must(evs).filter((e) => e.status !== 'archived').length, members: must(mem).length }, checkout: { available: rz.ok, mode: rz.mode || null, reason: rz.reason || null, key_id: rz.ok ? razorpay.keyId() || 'rzp_test_mock' : null }, dev_switch: config.devMode });
}));

router.post('/checkout', wrap(async (req, res) => {
  const org = await orgs.current(req); if (org.role !== 'owner') throw new HttpError(403, 'Only the organisation owner can buy a plan');
  const rz = razorpay.status(); if (!rz.ok) throw new HttpError(503, `Payments are not set up: ${rz.reason}`, { code: 'billing_not_configured' });
  const b = req.body || {}; let amount; let row;
  if (b.kind === 'credits') { amount = plans.TOPUP.price_inr * 100; row = { kind: 'credits', credits: plans.TOPUP.credits }; }
  else if (b.kind === 'plan' && plans.PLANS[b.plan] && plans.PLANS[b.plan].price_inr > 0) { amount = plans.PLANS[b.plan].price_inr * 100; row = { kind: 'plan', plan: b.plan }; }
  else throw new HttpError(400, 'Choose a paid plan or credits');
  const admin = adminDb();
  const pay = must(await admin.from('payments').insert({ org_id: org.id, user_id: req.user.id, amount_paise: amount, ...row }).select().single());
  let order; try { order = await razorpay.createOrder({ amountPaise: amount, receipt: pay.id, notes: { payment_id: pay.id, org_id: org.id } }); } catch (e) { must(await admin.from('payments').update({ status: 'failed' }).eq('id', pay.id)); throw new HttpError(502, 'Could not start the payment. Try again.'); }
  must(await admin.from('payments').update({ provider_order_id: order.id }).eq('id', pay.id));
  res.status(201).json({ payment_id: pay.id, order_id: order.id, amount, currency: 'INR', key_id: razorpay.keyId() || 'rzp_test_mock', mock: razorpay.mock(), description: row.kind === 'plan' ? `${plans.PLANS[row.plan].label} plan` : `${plans.TOPUP.credits} research credits` });
}));

// Apply a paid order exactly once (both the browser callback and the webhook land here).
async function applyPaid(admin, orderId, paymentId) {
  const pay = must(await admin.from('payments').select('*').eq('provider_order_id', orderId).maybeSingle()); if (!pay) return { ok: false, reason: 'unknown_order' };
  const claimed = must(await admin.from('payments').update({ status: 'paid', provider_payment_id: paymentId }).eq('id', pay.id).eq('status', 'created').select().maybeSingle());
  if (!claimed) return { ok: true, already: true, payment: pay };
  if (pay.kind === 'credits') await credits.grant(admin, pay.org_id, pay.credits, 'topup', pay.id);
  else {
    const p = plans.PLANS[pay.plan]; const org = must(await admin.from('organisations').select('*').eq('id', pay.org_id).single());
    const base = org.plan === pay.plan && org.plan_renews_at && new Date(org.plan_renews_at) > new Date() ? new Date(org.plan_renews_at) : new Date(); // renewing early extends
    must(await admin.from('organisations').update({ plan: pay.plan, plan_renews_at: new Date(base.getTime() + DAYS[p.period] * 86400000).toISOString(), credits: Math.max(org.credits, p.credits), credits_period_start: new Date().toISOString() }).eq('id', pay.org_id));
    must(await admin.from('credit_ledger').insert({ org_id: pay.org_id, delta: Math.max(0, p.credits - org.credits), reason: 'plan_purchase', ref: pay.id }));
  }
  return { ok: true, payment: claimed };
}

router.post('/verify', wrap(async (req, res) => {
  const org = await orgs.current(req); const b = req.body || {};
  const [o, p, s] = [b.razorpay_order_id, b.razorpay_payment_id, b.razorpay_signature].map((x) => (typeof x === 'string' ? x.slice(0, 200) : ''));
  if (!o || !p || !s || !razorpay.verifyPayment(o, p, s)) throw new HttpError(400, 'The payment could not be verified', { code: 'bad_signature' });
  const admin = adminDb(); const pay = must(await admin.from('payments').select('org_id').eq('provider_order_id', o).maybeSingle());
  if (!pay || pay.org_id !== org.id) throw new HttpError(404, 'Order not found');
  const r = await applyPaid(admin, o, p); res.json({ ok: r.ok, already: !!r.already });
}));

hook.post('/razorpay', wrap(async (req, res) => {
  if (!razorpay.verifyWebhook(req.rawBody, req.headers['x-razorpay-signature'])) return res.status(400).json({ error: 'Invalid signature' });
  const e = req.body || {}; const ent = (e.payload && ((e.payload.payment && e.payload.payment.entity) || (e.payload.order && e.payload.order.entity))) || {};
  const orderId = ent.order_id || ent.id; const paymentId = e.payload && e.payload.payment ? e.payload.payment.entity.id : null;
  if (['payment.captured', 'order.paid'].includes(e.event) && orderId && paymentId) await applyPaid(adminDb(), orderId, paymentId);
  else if (e.event === 'payment.failed' && orderId) must(await adminDb().from('payments').update({ status: 'failed' }).eq('provider_order_id', orderId).eq('status', 'created'));
  res.json({ ok: true });
}));

// Mock mode only (RAZORPAY_MOCK=1, never in production): complete the fake order the user just created.
router.post('/mock-pay', wrap(async (req, res) => {
  if (!razorpay.mock()) throw new HttpError(404, 'Not found');
  const org = await orgs.current(req); const o = String((req.body || {}).order_id || ''); const admin = adminDb();
  const pay = must(await admin.from('payments').select('org_id').eq('provider_order_id', o).maybeSingle()); if (!pay || pay.org_id !== org.id) throw new HttpError(404, 'Order not found');
  res.json(await applyPaid(admin, o, 'pay_mock_' + Date.now()));
}));

// Dev only: switch plan or add credits without paying (no payment keys needed to try the product).
router.post('/dev-plan', wrap(async (req, res) => {
  if (!config.devMode) throw new HttpError(404, 'Not found');
  const b = req.body || {}; const org = await orgs.current(req); const admin = adminDb();
  if (b.plan !== undefined) { if (!plans.PLANS[b.plan]) throw new HttpError(400, 'Unknown plan'); must(await admin.from('organisations').update({ plan: b.plan, plan_renews_at: b.plan === 'free' ? null : new Date(Date.now() + 31 * 86400000).toISOString() }).eq('id', org.id)); }
  if (b.credits !== undefined) { const n = Number(b.credits); if (!Number.isInteger(n) || n < 0 || n > 100000) throw new HttpError(400, 'credits must be a whole number'); must(await admin.from('organisations').update({ credits: n }).eq('id', org.id)); }
  res.json({ ok: true, plan: b.plan });
}));
module.exports = { router, hook, applyPaid };
