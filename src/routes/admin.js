// Admin metrics (reply rate, yes rate, rupees raised). Admins are listed in ADMIN_EMAILS; in dev mode the default dev user is an admin.
const express = require('express');
const { HttpError, wrap, must } = require('../http');
const config = require('../config');
const { adminDb } = require('../admin');
const metrics = require('../services/metrics');

const router = express.Router();
const isAdmin = (user) => {
  const list = String(process.env.ADMIN_EMAILS || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
  if (list.length) return list.includes(String(user.email || '').toLowerCase());
  return config.devMode && user.email === 'dev@localhost';
};
router.use((req, res, next) => (isAdmin(req.user) ? next() : next(new HttpError(403, 'Admins only'))));

router.get('/metrics', wrap(async (req, res) => {
  const a = adminDb(); if (!a) throw new HttpError(503, 'Not configured');
  const [leads, events, orgs, outreach] = await Promise.all(['leads', 'events', 'organisations', 'outreach_events'].map(async (t) => must(await a.from(t).select('*').limit(50000))));
  res.json({ ...metrics.build({ leads: leads.filter((l) => l.event_id), events, orgs, outreach }), generated_at: new Date().toISOString() });
}));
router.get('/me', (req, res) => res.json({ admin: true }));
module.exports = { router, isAdmin };
