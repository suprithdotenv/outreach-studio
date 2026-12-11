const express = require('express');
const { HttpError, wrap, must, dbError } = require('../http');
const { validateLead, requireUuid, LEAD_STATUSES } = require('../validate');
const { parseLeadsCsv } = require('../services/csv');
const { scoreLead, statusForScore } = require('../services/scoring');
const { getOwned, logHistory } = require('./common');

const router = express.Router();
const MAX_IMPORT_ROWS = 500;

async function scoreOne(req, lead, campaign) {
  const { score, reasons } = scoreLead(lead, {
    job_title: campaign.job_title, industry: campaign.industry,
    location: campaign.location, company_type: campaign.company_type,
  });
  const status = statusForScore(lead.status, score);
  const updated = must(await req.db.from('leads').update({ lead_score: score, status }).eq('id', lead.id).select().single());
  return { lead: updated, score, reasons };
}

async function onStatusChange(req, lead, newStatus) {
  if (newStatus === 'replied' || newStatus === 'do_not_contact') {
    // No follow-ups for opted-out or replied leads.
    must(await req.db.from('follow_ups').update({ status: 'skipped' }).eq('lead_id', lead.id).eq('status', 'pending'));
    await logHistory(req, {
      lead_id: lead.id, channel: 'linkedin',
      direction: newStatus === 'replied' ? 'inbound' : 'system',
      event: `status_${newStatus}`,
      content: newStatus === 'replied' ? 'Lead marked as replied' : 'Lead marked as do not contact',
    });
  }
}

router.get('/', wrap(async (req, res) => {
  let q = req.db.from('leads').select('*');
  if (req.query.status !== undefined) {
    if (!LEAD_STATUSES.includes(req.query.status)) throw new HttpError(400, 'Invalid status filter');
    q = q.eq('status', req.query.status);
  }
  res.json(must(await q.order('created_at', { ascending: false })));
}));

router.post('/', wrap(async (req, res) => {
  const data = validateLead(req.body);
  const row = must(await req.db.from('leads').insert({ ...data, user_id: req.user.id }).select().single());
  res.status(201).json(row);
}));

router.post('/import', wrap(async (req, res) => {
  const csv = req.body && req.body.csv;
  if (typeof csv !== 'string' || !csv.trim()) throw new HttpError(400, 'csv text is required');
  let campaignId = null;
  if (req.body.campaign_id) {
    campaignId = requireUuid(req.body.campaign_id, 'campaign_id');
    await getOwned(req.db, 'campaigns', campaignId, 'Campaign');
  }
  const parsed = parseLeadsCsv(csv);
  if (parsed.error) throw new HttpError(400, parsed.error);
  if (parsed.rows.length > MAX_IMPORT_ROWS) throw new HttpError(400, `At most ${MAX_IMPORT_ROWS} rows per import`);
  let imported = 0;
  const errors = [];
  for (const { line, data } of parsed.rows) {
    try {
      const clean = validateLead(data);
      if (campaignId) clean.campaign_id = campaignId;
      const { error } = await req.db.from('leads').insert({ ...clean, user_id: req.user.id });
      if (error) throw dbError(error);
      imported++;
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      errors.push({ line, error: e.details ? e.details.join('; ') : e.message });
    }
  }
  res.json({ imported, failed: errors.length, errors });
}));

router.post('/score-all', wrap(async (req, res) => {
  const body = req.body || {};
  let fixed = null;
  if (body.campaign_id) {
    requireUuid(body.campaign_id, 'campaign_id');
    fixed = await getOwned(req.db, 'campaigns', body.campaign_id, 'Campaign');
  }
  const leads = must(await req.db.from('leads').select('*'));
  const campaigns = {};
  let scored = 0; let skipped = 0;
  for (const lead of leads) {
    let campaign = fixed;
    if (!campaign && lead.campaign_id) {
      campaign = campaigns[lead.campaign_id] = campaigns[lead.campaign_id] || await getOwned(req.db, 'campaigns', lead.campaign_id, 'Campaign');
    }
    if (!campaign) { skipped++; continue; }
    await scoreOne(req, lead, campaign);
    scored++;
  }
  res.json({ scored, skipped });
}));

router.get('/:id', wrap(async (req, res) => {
  res.json(await getOwned(req.db, 'leads', req.params.id, 'Lead'));
}));

router.put('/:id', wrap(async (req, res) => {
  const lead = await getOwned(req.db, 'leads', req.params.id, 'Lead');
  const data = validateLead(req.body, { partial: true });
  if (!Object.keys(data).length) throw new HttpError(400, 'No fields to update');
  const row = must(await req.db.from('leads').update(data).eq('id', lead.id).select().single());
  if (data.status && data.status !== lead.status) await onStatusChange(req, lead, data.status);
  res.json(row);
}));

router.delete('/:id', wrap(async (req, res) => {
  await getOwned(req.db, 'leads', req.params.id, 'Lead');
  must(await req.db.from('leads').delete().eq('id', req.params.id));
  res.status(204).end();
}));

router.post('/:id/score', wrap(async (req, res) => {
  const lead = await getOwned(req.db, 'leads', req.params.id, 'Lead');
  const cid = (req.body && req.body.campaign_id) || lead.campaign_id;
  if (!cid) throw new HttpError(400, 'campaign_id is required (lead has no campaign)');
  requireUuid(cid, 'campaign_id');
  const campaign = await getOwned(req.db, 'campaigns', cid, 'Campaign');
  res.json(await scoreOne(req, lead, campaign));
}));

router.get('/:id/history', wrap(async (req, res) => {
  const lead = await getOwned(req.db, 'leads', req.params.id, 'Lead');
  res.json(must(await req.db.from('outreach_history').select('*').eq('lead_id', lead.id).order('created_at', { ascending: false })));
}));

module.exports = router;
