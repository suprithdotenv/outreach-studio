// Billing. In dev mode (no Supabase), the plan can be switched manually. Real checkout is added alongside (Razorpay, test mode).
const express = require('express');
const { HttpError, wrap } = require('../http');
const config = require('../config');
const orgs = require('../services/orgs');
const plans = require('../services/plans');
const { adminDb } = require('../admin');

const router = express.Router();

router.post('/dev-plan', wrap(async (req, res) => {
  if (!config.devMode) throw new HttpError(404, 'Not found');
  const plan = (req.body || {}).plan;
  if (!plans.PLANS[plan]) throw new HttpError(400, 'Unknown plan');
  const org = await orgs.current(req);
  await adminDb().from('organisations').update({ plan }).eq('id', org.id); // service role: clients cannot change their own plan
  res.json({ ok: true, plan });
}));
module.exports = router;
