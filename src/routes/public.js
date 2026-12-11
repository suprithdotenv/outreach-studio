// Public unsubscribe page. Uses the service-role client (TRUST BOUNDARY): every write is scoped to the
// user_id + lead_id carried in the HMAC-signed token, and nothing else is read or written.
const express = require('express');
const rateLimit = require('express-rate-limit');
const { adminDb } = require('../admin');
const unsub = require('../services/unsub');
const msg = require('../services/messaging');
const { must } = require('../http');

const router = express.Router();
router.use(rateLimit({ windowMs: 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false, handler: (req, res) => res.status(429).type('text').send('Too many requests') }));

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>body{font-family:system-ui,sans-serif;background:#F6F7FB;color:#0B1020;display:grid;place-items:center;min-height:100vh;margin:0}main{background:#fff;border:1px solid #E6E8F0;border-radius:12px;padding:32px;max-width:420px;text-align:center}button{background:#5B5BF0;color:#fff;border:0;border-radius:8px;padding:10px 20px;font-size:16px;cursor:pointer}</style></head><body><main>${body}</main></body></html>`;

function send(res, status, title, body) {
  // This page needs its inline <style>; relax style-src for this route only (no scripts).
  res.status(status).set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
    .set('Cache-Control', 'no-store').type('html').send(page(title, body));
}

router.get('/:token', (req, res) => {
  if (!unsub.verify(req.params.token)) return send(res, 400, 'Invalid link', '<h1>Invalid link</h1><p>This unsubscribe link is not valid.</p>');
  // GET never unsubscribes (mail scanners prefetch links); the user confirms with a POST.
  send(res, 200, 'Unsubscribe', `<h1>Unsubscribe</h1><p>Confirm that you no longer want to receive emails from this sender.</p>
<form method="post" action="/u/${esc(req.params.token)}"><button type="submit">Unsubscribe</button></form>`);
});

// Also the RFC 8058 one-click endpoint (mail clients POST "List-Unsubscribe=One-Click").
router.post('/:token', async (req, res) => {
  const t = unsub.verify(req.params.token);
  if (!t) return send(res, 400, 'Invalid link', '<h1>Invalid link</h1><p>This unsubscribe link is not valid.</p>');
  const db = adminDb();
  if (!db) return send(res, 503, 'Unavailable', '<h1>Temporarily unavailable</h1><p>Please try again later.</p>');
  try {
    const lead = must(await db.from('leads').select('*').eq('user_id', t.userId).eq('id', t.leadId).maybeSingle());
    if (lead && !lead.unsubscribed_at) {
      must(await db.from('leads').update({ status: 'do_not_contact', unsubscribed_at: new Date().toISOString() }).eq('user_id', t.userId).eq('id', lead.id));
      await msg.onStatusChange(db, t.userId, lead, 'do_not_contact', { quiet: true });
      await msg.addSuppression(db, t.userId, lead.email, 'unsubscribe');
      // Upgrade a plain do-not-contact suppression to "unsubscribe" so it cannot be removed by mistake.
      if (lead.email) must(await db.from('suppressions').update({ reason: 'unsubscribe' }).eq('user_id', t.userId).eq('email', lead.email.toLowerCase()));
      await msg.stopEnrollments(db, t.userId, lead.id, 'unsubscribed');
      await msg.logEvent(db, t.userId, { lead_id: lead.id, channel: 'email', direction: 'inbound', event: 'unsubscribed', content: 'Recipient unsubscribed via link' });
    }
    send(res, 200, 'Unsubscribed', '<h1>You are unsubscribed</h1><p>You will not receive further emails from this sender.</p>');
  } catch (e) {
    console.error('unsubscribe failed:', e.message);
    send(res, 500, 'Error', '<h1>Something went wrong</h1><p>Please try again later.</p>');
  }
});

module.exports = router;
