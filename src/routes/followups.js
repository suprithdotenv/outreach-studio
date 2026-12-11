const express = require('express');
const { HttpError, wrap, must } = require('../http');
const { requireUuid } = require('../validate');
const { validateMessage } = require('../services/safety');
const llm = require('../services/llm');
const msg = require('../services/messaging');
const sequencer = require('../services/sequencer');
const { getOwned, logHistory } = require('./common');

// Blocked = replied / do-not-contact / unsubscribed, or the address is on the suppression list.
const blockedReason = async (req, lead) => {
  if (msg.leadBlocked(lead)) return lead.unsubscribed_at ? 'unsubscribed' : lead.status;
  if (await msg.isSuppressed(req.db, req.user.id, lead.email)) return 'suppressed';
  return null;
};

const router = express.Router();
const DAY = 24 * 3600 * 1000;

router.get('/', wrap(async (req, res) => {
  const rows = must(await req.db.from('follow_ups').select('*').order('created_at', { ascending: false }));
  if (!rows.length) return res.json([]);
  const ids = [...new Set(rows.map((f) => f.lead_id))];
  const leads = must(await req.db.from('leads').select('id,name,company,status').in('id', ids));
  const history = must(await req.db.from('outreach_history').select('*').in('lead_id', ids).order('created_at', { ascending: true }));
  const byLead = Object.fromEntries(leads.map((l) => [l.id, l]));
  res.json(rows.map((f) => ({
    ...f,
    lead: byLead[f.lead_id] || null,
    history: history.filter((h) => h.lead_id === f.lead_id),
  })));
}));

router.post('/generate', wrap(async (req, res) => {
  const b = req.body || {};
  requireUuid(b.lead_id, 'lead_id');
  const lead = await getOwned(req.db, 'leads', b.lead_id, 'Lead');
  const why = await blockedReason(req, lead);
  if (why) throw new HttpError(409, `Lead is ${why}; no follow-up allowed`);

  const sent = must(await req.db.from('generated_messages').select('*')
    .eq('lead_id', lead.id).eq('approval_status', 'sent').order('sent_at', { ascending: false }));
  if (!sent.length) throw new HttpError(409, 'No sent message for this lead yet; nothing to follow up on');
  const pending = must(await req.db.from('follow_ups').select('id').eq('lead_id', lead.id).eq('status', 'pending'));
  if (pending.length) throw new HttpError(409, 'A pending follow-up already exists for this lead');

  const prev = sent[0];
  const gen = await llm.generateMessage({
    lead, campaign: null, channel: prev.channel,
    followUp: { subject: prev.subject, body: prev.body },
    profile: await sequencer.getProfile(req.db, req.user.id),
  });
  const v = await validateMessage(gen);
  if (v.result !== 'PASS') throw new HttpError(422, 'Generated follow-up failed safety validation', { validation: v });
  const row = must(await req.db.from('follow_ups').insert({
    user_id: req.user.id, lead_id: lead.id, message_id: prev.id, status: 'pending',
    suggested_message: gen.subject ? `Subject: ${gen.subject}\n\n${gen.body}` : gen.body,
    next_action: `Review, then send manually via ${prev.channel} and mark as sent`,
    due_at: new Date(Date.now() + 3 * DAY).toISOString(),
  }).select().single());
  res.status(201).json({ ...row, provider: gen.provider });
}));

async function loadPending(req) {
  const f = await getOwned(req.db, 'follow_ups', req.params.id, 'Follow-up');
  if (f.status !== 'pending') throw new HttpError(409, `Follow-up is already ${f.status}`);
  return f;
}

router.post('/:id/mark-sent', wrap(async (req, res) => {
  const f = await loadPending(req);
  const lead = await getOwned(req.db, 'leads', f.lead_id, 'Lead');
  const why = await blockedReason(req, lead);
  if (why) {
    must(await req.db.from('follow_ups').update({ status: 'skipped' }).eq('id', f.id));
    throw new HttpError(409, `Lead is ${why}; follow-up skipped`);
  }
  const v = await validateMessage({ body: f.suggested_message });
  if (v.result !== 'PASS') throw new HttpError(400, 'Follow-up failed safety validation and cannot be sent', { validation: v });
  const orig = f.message_id ? await getOwned(req.db, 'generated_messages', f.message_id, 'Message') : null;
  const row = must(await req.db.from('follow_ups').update({ status: 'sent' }).eq('id', f.id).select().single());
  await logHistory(req, {
    lead_id: lead.id, message_id: f.message_id, channel: orig ? orig.channel : 'email',
    direction: 'outbound', event: 'follow_up_sent', content: f.suggested_message,
  });
  res.json(row);
}));

router.post('/:id/skip', wrap(async (req, res) => {
  const f = await loadPending(req);
  res.json(must(await req.db.from('follow_ups').update({ status: 'skipped' }).eq('id', f.id).select().single()));
}));

module.exports = router;
