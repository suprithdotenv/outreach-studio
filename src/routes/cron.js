// Scheduled sends. Service-role client (TRUST BOUNDARY); authenticated only by CRON_SECRET.
// Vercel Cron calls GET with "Authorization: Bearer $CRON_SECRET" when CRON_SECRET is set in the project.
const crypto = require('crypto');
const express = require('express');
const config = require('../config');
const { adminDb } = require('../admin');
const { wrap } = require('../http');
const { runCron } = require('../services/sequencer');

const router = express.Router();

function authorized(req) {
  const secret = config.cronSecret;
  if (!secret) return false; // never open when unset
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
  if (!m) return false;
  const a = crypto.createHash('sha256').update(m[1]).digest();
  const b = crypto.createHash('sha256').update(secret).digest();
  return crypto.timingSafeEqual(a, b);
}

router.all('/run', wrap(async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!authorized(req)) return res.status(401).json({ error: 'Unauthorized' });
  const db = adminDb();
  if (!db) return res.status(503).json({ error: 'SUPABASE_SERVICE_ROLE_KEY is not configured' });
  // `now` override exists for tests/time travel and is ignored in production.
  let now = new Date();
  if (!config.isProduction && req.query.now) {
    const t = new Date(req.query.now);
    if (!Number.isNaN(t.getTime())) now = t;
  }
  res.json(await runCron(db, { now }));
}));

module.exports = router;
