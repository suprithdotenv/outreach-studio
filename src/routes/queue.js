const express = require('express');
const { HttpError, wrap, must, fetchAll } = require('../http');
const { requireUuid, CHANNELS } = require('../validate');
const msg = require('../services/messaging');
const sequencer = require('../services/sequencer');
const { fillPlaceholders } = require('../services/placeholders');

const router = express.Router();

// Review queue: messages awaiting a decision (default pending). Filters: campaign, validation=PASS|FAIL, channel, status.
router.get('/queue', wrap(async (req, res) => {
  const qs = req.query;
  const status = qs.status === undefined ? 'pending' : qs.status;
  if (!['pending', 'approved'].includes(status)) throw new HttpError(400, "status must be 'pending' or 'approved'");
  const rows = await fetchAll(() => {
    let q = req.db.from('generated_messages').select('*').eq('approval_status', status).order('created_at', { ascending: true });
    if (qs.campaign !== undefined) q = q.eq('campaign_id', requireUuid(qs.campaign, 'campaign'));
    if (qs.validation !== undefined) {
      if (!['PASS', 'FAIL'].includes(qs.validation)) throw new HttpError(400, 'validation must be PASS or FAIL');
      q = q.eq('validation_result', qs.validation);
    }
    if (qs.channel !== undefined) {
      const ALL = [...CHANNELS, 'walkin', 'phone'];
      if (!ALL.includes(qs.channel)) throw new HttpError(400, `channel must be one of: ${ALL.join(', ')}`);
      q = q.eq('channel', qs.channel);
    }
    return q;
  }, { maxPages: 2 });
  // Preview/copy text has the sender name filled in (older drafts may still hold the raw "[Your name]").
  const profile = rows.length ? await sequencer.getProfile(req.db, req.user.id) : null;
  const filled = rows.map((m) => ({ ...m, subject: fillPlaceholders(m.subject, profile), body: fillPlaceholders(m.body, profile) }));
  res.json(await msg.withLeads(req.db, filled));
}));

// Inbox: recorded replies (manual or webhook), newest first.
router.get('/replies', wrap(async (req, res) => {
  const rows = must(await req.db.from('outreach_history').select('*').eq('direction', 'inbound').order('created_at', { ascending: false }).limit(200));
  if (!rows.length) return res.json([]);
  const leads = must(await req.db.from('leads').select('id,name,email,company,status,pipeline_stage'));
  const byId = Object.fromEntries(leads.map((l) => [l.id, l]));
  res.json(rows.map((r) => ({ ...r, lead: byId[r.lead_id] || null })));
}));

module.exports = router;
