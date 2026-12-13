// Resend webhooks (delivery events + inbound replies). Service-role client (TRUST BOUNDARY).
// Authenticated by the Svix signature (RESEND_WEBHOOK_SECRET); each write targets only rows matched
// from the event (by provider message id or recipient/sender address) and is scoped by that row's user_id.
const crypto = require('crypto');
const express = require('express');
const config = require('../config');
const { adminDb } = require('../admin');
const { wrap, must } = require('../http');
const msg = require('../services/messaging');
const identity = require('../services/email/identity');

const router = express.Router();
const TOLERANCE_S = 5 * 60;

// Svix: sign `${id}.${timestamp}.${rawBody}` with base64-decoded secret (after "whsec_"); header holds "v1,<sig> ...".
function verifySignature(req, now = Date.now()) {
  const secret = config.resendWebhookSecret;
  const id = req.headers['svix-id']; const ts = req.headers['svix-timestamp']; const sigHeader = req.headers['svix-signature'];
  if (!secret || !id || !ts || !sigHeader || !req.rawBody) return false;
  if (!/^\d+$/.test(ts) || Math.abs(now / 1000 - Number(ts)) > TOLERANCE_S) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = crypto.createHmac('sha256', key).update(`${id}.${ts}.`).update(req.rawBody).digest();
  return String(sigHeader).split(' ').some((part) => {
    const [v, sig] = part.split(',');
    if (v !== 'v1' || !sig) return false;
    const got = Buffer.from(sig, 'base64');
    return got.length === expected.length && crypto.timingSafeEqual(got, expected);
  });
}

const addr = (s) => {
  const m = /<([^>]+)>/.exec(String(s || ''));
  return (m ? m[1] : String(s || '')).trim().toLowerCase();
};

async function handleBounceOrComplaint(db, data, reason) {
  const id = data.email_id;
  if (!id) return;
  const msgs = must(await db.from('generated_messages').select('*').eq('provider_message_id', id));
  for (const m of msgs) {
    const lead = must(await db.from('leads').select('*').eq('user_id', m.user_id).eq('id', m.lead_id).maybeSingle());
    if (!lead) continue;
    must(await db.from('generated_messages').update({ send_status: reason === 'bounce' ? 'bounced' : m.send_status }).eq('user_id', m.user_id).eq('id', m.id));
    await msg.addSuppression(db, m.user_id, lead.email, reason);
    await msg.stopEnrollments(db, m.user_id, lead.id, 'stopped');
    if (reason === 'complaint' && lead.status !== 'do_not_contact') {
      must(await db.from('leads').update({ status: 'do_not_contact' }).eq('user_id', m.user_id).eq('id', lead.id));
      await msg.onStatusChange(db, m.user_id, lead, 'do_not_contact', { quiet: true });
    }
    await msg.logEvent(db, m.user_id, { lead_id: lead.id, message_id: m.id, channel: 'email', direction: 'system', event: reason === 'bounce' ? 'email_bounced' : 'email_complained', content: `Provider reported a ${reason}` });
  }
}

// Candidate provider ids from In-Reply-To / References: the raw tokens plus the part before "@" of each <id@host>.
function refCandidates(data) {
  const h = data.headers || {};
  const raw = [data.in_reply_to, data.references, h['in-reply-to'], h['In-Reply-To'], h.references, h.References]
    .filter(Boolean).map((v) => (Array.isArray(v) ? v.join(' ') : String(v))).join(' ');
  const out = new Set();
  for (const tok of raw.split(/[\s,<>]+/).filter(Boolean).slice(0, 20)) {
    out.add(tok);
    if (tok.includes('@')) out.add(tok.split('@')[0]);
  }
  return [...out].filter((t) => t.length <= 200).slice(0, 20);
}

const toList = (to) => (Array.isArray(to) ? to : [to]).filter(Boolean).map(addr);

// Inbound email attribution. Never matches across users and never scans a global list:
//  1. In-Reply-To/References -> generated_messages.provider_message_id (indexed lookup), or
//  2. a tagged inbound recipient (replies+<lead id>@RESEND_INBOUND_EMAIL domain) sent from that lead's address, or
//  3. fallback: the message was addressed to exactly one user's sender_email/reply_to, and that user has emailed this sender.
async function handleInbound(db, data) {
  const from = addr(data.from);
  if (!from) return;
  let target = null;
  const cands = refCandidates(data);
  if (cands.length) {
    const hits = must(await db.from('generated_messages').select('user_id,lead_id').eq('approval_status', 'sent').eq('channel', 'email').in('provider_message_id', cands).order('sent_at', { ascending: false }).limit(1));
    if (hits.length) target = { userId: hits[0].user_id, leadId: hits[0].lead_id };
  }
  if (!target) { // 2. tagged Reply-To from the bot sender: replies+<lead id>@inbound, accepted only from that lead's own address
    for (const to of toList(data.to)) {
      const leadId = identity.leadIdFromInbound(to);
      if (!leadId) continue;
      const lead = must(await db.from('leads').select('id,user_id,email').eq('id', leadId).maybeSingle());
      if (!lead || String(lead.email || '').toLowerCase() !== from) continue;
      const sent = must(await db.from('generated_messages').select('id').eq('user_id', lead.user_id).eq('lead_id', lead.id).eq('approval_status', 'sent').eq('channel', 'email').limit(1));
      if (sent.length) { target = { userId: lead.user_id, leadId: lead.id }; break; }
    }
  }
  if (!target) {
    const owners = new Set();
    for (const to of toList(data.to)) {
      for (const col of ['sender_email', 'reply_to']) {
        for (const p of must(await db.from('profiles').select('id').eq(col, to).limit(3))) owners.add(p.id);
      }
    }
    if (owners.size !== 1) return; // unknown or ambiguous recipient: do not guess
    const userId = [...owners][0];
    const lead = must(await db.from('leads').select('id').eq('user_id', userId).eq('email', from).maybeSingle());
    if (!lead) return;
    const sent = must(await db.from('generated_messages').select('id').eq('user_id', userId).eq('lead_id', lead.id).eq('approval_status', 'sent').eq('channel', 'email').limit(1));
    if (!sent.length) return;
    target = { userId, leadId: lead.id };
  }
  const lead = must(await db.from('leads').select('*').eq('user_id', target.userId).eq('id', target.leadId).maybeSingle());
  if (!lead) return;
  await msg.recordReply(db, target.userId, lead, { content: [data.subject, data.text].filter(Boolean).join('\n\n') || null, source: 'webhook' });
}

router.post('/resend', wrap(async (req, res) => {
  if (!config.resendWebhookSecret) return res.status(503).json({ error: 'RESEND_WEBHOOK_SECRET is not configured' });
  if (!verifySignature(req)) return res.status(401).json({ error: 'Invalid signature' });
  const db = adminDb();
  if (!db) return res.status(503).json({ error: 'SUPABASE_SERVICE_ROLE_KEY is not configured' });
  const { type, data } = req.body || {};
  if (data && typeof data === 'object') {
    if (type === 'email.bounced') await handleBounceOrComplaint(db, data, 'bounce');
    else if (type === 'email.complained') await handleBounceOrComplaint(db, data, 'complaint');
    else if (type === 'email.received') await handleInbound(db, data);
    // email.delivered and other events need no state change (send_status is already 'sent').
  }
  res.json({ ok: true });
}));

module.exports = router;
module.exports.verifySignature = verifySignature;
