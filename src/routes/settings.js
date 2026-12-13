const express = require('express');
const { HttpError, wrap, must } = require('../http');
const { validateProfile, requireUuid, EMAIL_RE } = require('../validate');
const email = require('../services/email');
const llm = require('../services/llm');
const unsub = require('../services/unsub');
const limits = require('../services/limits');
const sequencer = require('../services/sequencer');
const msg = require('../services/messaging');
const { getOwned } = require('./common');

const router = express.Router();
const REMOVABLE = ['do_not_contact', 'bounce'];

async function settings(req) {
  const p = await sequencer.getProfile(req.db, req.user.id);
  const sent_today = await limits.sentToday(req.db, req.user.id, p.timezone);
  return { ...p, id: req.user.id, email: req.user.email || null, sent_today };
}

router.get('/settings', wrap(async (req, res) => res.json(await settings(req))));

router.put('/settings', wrap(async (req, res) => {
  const data = validateProfile(req.body);
  if (!Object.keys(data).length) throw new HttpError(400, 'No fields to update');
  const cur = must(await req.db.from('profiles').select('id').eq('id', req.user.id).maybeSingle());
  if (cur) must(await req.db.from('profiles').update(data).eq('id', req.user.id));
  else must(await req.db.from('profiles').insert({ id: req.user.id, ...data }));
  res.json(await settings(req));
}));

// What the server can actually do right now (drives UI banners).
router.get('/email/status', wrap(async (req, res) => {
  const p = await sequencer.getProfile(req.db, req.user.id);
  const missing = ['sender_name', 'sender_email', 'physical_address'].filter((k) => !p[k]);
  const prov = await email.resolve(req.db, req.user.id);
  const gmail = require('../services/email/gmail');
  const config = require('../config');
  const identity = require('../services/email/identity');
  res.json({
    sender: prov.name === 'resend' ? { mode: 'bot', configured: !!config.resendFrom, from: config.resendFrom || null, brand: config.senderBrand, reply_to: identity.userReplyAddress(p), replies_tracked: !!config.resendInbound } : null,
    provider: prov.name, ai: llm.providerName(), gmail: { configured: gmail.configured() && require('../services/crypto').configured(), mock: gmail.mock(), connected: prov.name === 'gmail', address: prov.account ? prov.account.address : null },
    unsubscribe_configured: unsub.configured(), profile_ready: !missing.length, missing,
  });
}));

router.get('/suppressions', wrap(async (req, res) => {
  res.json(must(await req.db.from('suppressions').select('*').order('created_at', { ascending: false }).limit(1000)));
}));

router.post('/suppressions', wrap(async (req, res) => {
  const b = req.body || {};
  const addr = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
  if (!EMAIL_RE.test(addr) || addr.length > 254) throw new HttpError(400, 'A valid email is required');
  const reason = b.reason === undefined ? 'do_not_contact' : b.reason;
  if (!['do_not_contact', 'bounce'].includes(reason)) throw new HttpError(400, "reason must be 'do_not_contact' or 'bounce'");
  const row = must(await req.db.from('suppressions').insert({ user_id: req.user.id, email: addr, reason }).select().single());
  // Stop any running sequences for leads with this address.
  const leads = must(await req.db.from('leads').select('id').eq('email', addr));
  for (const l of leads) await msg.stopEnrollments(req.db, req.user.id, l.id, 'stopped');
  res.status(201).json(row);
}));

router.delete('/suppressions/:id', wrap(async (req, res) => {
  const s = await getOwned(req.db, 'suppressions', requireUuid(req.params.id, 'id'), 'Suppression');
  if (!REMOVABLE.includes(s.reason)) throw new HttpError(409, `Suppressions with reason "${s.reason}" cannot be removed`);
  must(await req.db.from('suppressions').delete().eq('id', s.id));
  res.status(204).end();
}));

module.exports = router;
