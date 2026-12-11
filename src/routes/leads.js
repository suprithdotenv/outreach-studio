const express = require('express');
const { HttpError, wrap, must, chunk } = require('../http');
const { validateLead, requireUuid, isUuid, LEAD_STATUSES, STAGES } = require('../validate');
const { parseLeadsCsv } = require('../services/csv');
const importer = require('../services/importer');
const { scoreLead, statusForScore } = require('../services/scoring');
const msg = require('../services/messaging');
const { getOwned } = require('./common');
const { enrollLeads } = require('./sequences');

const router = express.Router();
const SORTS = ['created_at', 'updated_at', 'name', 'lead_score', 'position'];

async function scoreOne(req, lead, campaign) {
  const { score, reasons } = scoreLead(lead, {
    job_title: campaign.job_title, industry: campaign.industry,
    location: campaign.location, company_type: campaign.company_type,
  });
  const status = statusForScore(lead.status, score);
  const updated = must(await req.db.from('leads').update({ lead_score: score, status }).eq('id', lead.id).select().single());
  return { lead: updated, score, reasons };
}

const onStatusChange = (req, lead, status) => msg.onStatusChange(req.db, req.user.id, lead, status);

// Filters: q, status, stage, campaign. sort=[-]created_at|updated_at|name|lead_score|position. page/page_size paginate;
// the total is returned in the X-Total-Count header. The body is always an array.
router.get('/', wrap(async (req, res) => {
  const qs = req.query;
  let q = req.db.from('leads').select('*', { count: 'exact' });
  if (qs.status !== undefined) {
    if (!LEAD_STATUSES.includes(qs.status)) throw new HttpError(400, 'Invalid status filter');
    q = q.eq('status', qs.status);
  }
  if (qs.stage !== undefined) {
    if (!STAGES.includes(qs.stage)) throw new HttpError(400, 'Invalid stage filter');
    q = q.eq('pipeline_stage', qs.stage);
  }
  if (qs.campaign !== undefined) q = q.eq('campaign_id', requireUuid(qs.campaign, 'campaign'));
  if (typeof qs.q === 'string' && qs.q.trim()) {
    const t = qs.q.trim().slice(0, 100).replace(/[,()%*\\_"']/g, ' ').trim();
    if (t) q = q.or(`name.ilike.%${t}%,company.ilike.%${t}%,email.ilike.%${t}%`);
  }
  let sort = typeof qs.sort === 'string' ? qs.sort : '-created_at';
  const asc = !sort.startsWith('-');
  sort = sort.replace(/^-/, '');
  if (!SORTS.includes(sort)) throw new HttpError(400, `sort must be one of: ${SORTS.join(', ')}`);
  q = q.order(sort, { ascending: asc });
  if (qs.page !== undefined || qs.page_size !== undefined) {
    const page = Math.max(1, parseInt(qs.page, 10) || 1);
    const size = Math.min(200, Math.max(1, parseInt(qs.page_size, 10) || 50));
    q = q.range((page - 1) * size, page * size - 1);
  }
  const { data, error, count } = await q;
  if (error) throw require('../http').dbError(error);
  res.set('X-Total-Count', String(count == null ? data.length : count));
  res.json(data);
}));

router.post('/', wrap(async (req, res) => {
  const data = validateLead(req.body);
  const row = must(await req.db.from('leads').insert({ ...data, user_id: req.user.id }).select().single());
  res.status(201).json(row);
}));

async function parseImportBody(req) {
  const b = req.body || {};
  if (Array.isArray(b.rows)) { // client already parsed and mapped
    if (b.rows.length > importer.MAX_IMPORT_ROWS) throw new HttpError(400, `At most ${importer.MAX_IMPORT_ROWS} rows per import`);
    return { rows: b.rows.map((data, i) => ({ line: i + 1, data: data && typeof data === 'object' ? data : {} })) };
  }
  if (typeof b.csv !== 'string' || !b.csv.trim()) throw new HttpError(400, 'csv text (or rows) is required');
  const parsed = parseLeadsCsv(b.csv, b.mapping);
  if (parsed.error) throw new HttpError(400, parsed.error);
  if (parsed.rows.length > importer.MAX_IMPORT_ROWS) throw new HttpError(400, `At most ${importer.MAX_IMPORT_ROWS} rows per import`);
  return parsed;
}

// Preview: headers, suggested/used column mapping, sample rows, and what would happen to each row.
router.post('/import/preview', wrap(async (req, res) => {
  const parsed = await parseImportBody(req);
  const plan = await importer.classify(req.db, parsed.rows);
  res.json({
    headers: parsed.headers || null, mapping: parsed.mapping || null, sample: parsed.sample || null,
    total_rows: parsed.rows.length, will_create: plan.fresh.length,
    duplicates: plan.dupes.slice(0, 50).map((d) => ({ line: d.line, email: d.lead.email, reason: d.reason })),
    duplicate_count: plan.dupes.length, invalid: plan.invalid.slice(0, 50), invalid_count: plan.invalid.length,
  });
}));

// Import: body {csv, mapping?, onDuplicate?: 'skip'|'update', campaign_id?} or {rows: [...], ...}.
router.post('/import', wrap(async (req, res) => {
  const b = req.body || {};
  let campaignId = null;
  if (b.campaign_id) {
    campaignId = requireUuid(b.campaign_id, 'campaign_id');
    await getOwned(req.db, 'campaigns', campaignId, 'Campaign');
  }
  if (b.onDuplicate !== undefined && !['skip', 'update'].includes(b.onDuplicate)) throw new HttpError(400, "onDuplicate must be 'skip' or 'update'");
  const parsed = await parseImportBody(req);
  const plan = await importer.classify(req.db, parsed.rows);
  const r = await importer.run(req.db, req.user.id, plan, { onDuplicate: b.onDuplicate || 'skip', campaignId });
  res.json({ ...r, imported: r.created + r.updated, failed: r.invalid.length, errors: r.invalid });
}));

// Bulk actions on up to 200 leads: delete | status | enroll | score | tag.
router.post('/bulk', wrap(async (req, res) => {
  const b = req.body || {};
  if (!Array.isArray(b.ids) || !b.ids.length || b.ids.length > 200 || !b.ids.every(isUuid)) throw new HttpError(400, 'ids must be 1-200 valid ids');
  const ids = [...new Set(b.ids)];
  const leads = [];
  for (const part of chunk(ids, 50)) leads.push(...must(await req.db.from('leads').select('*').in('id', part)));
  const missing = ids.filter((id) => !leads.some((l) => l.id === id));
  const out = { action: b.action, done: 0, skipped: missing.map((id) => ({ id, reason: 'not_found' })) };
  switch (b.action) {
    case 'delete':
      for (const part of chunk(leads.map((l) => l.id), 50)) must(await req.db.from('leads').delete().in('id', part));
      out.done = leads.length; break;
    case 'status': {
      if (!LEAD_STATUSES.includes(b.status)) throw new HttpError(400, `status must be one of: ${LEAD_STATUSES.join(', ')}`);
      for (const l of leads) {
        if (l.status === b.status) { out.skipped.push({ id: l.id, reason: 'unchanged' }); continue; }
        if (l.unsubscribed_at) { out.skipped.push({ id: l.id, reason: 'unsubscribed' }); continue; }
        if (l.status === 'do_not_contact') { out.skipped.push({ id: l.id, reason: 'do_not_contact' }); continue; } // lift DNC one lead at a time, with confirmation
        must(await req.db.from('leads').update({ status: b.status }).eq('id', l.id));
        await onStatusChange(req, l, b.status); out.done++;
      }
      break;
    }
    case 'enroll': {
      const campaign = await getOwned(req.db, 'campaigns', requireUuid(b.campaign_id, 'campaign_id'), 'Campaign');
      const r = await enrollLeads(req, campaign, leads);
      out.done = r.enrolled; out.skipped.push(...r.skipped); break;
    }
    case 'score': {
      const fixed = b.campaign_id ? await getOwned(req.db, 'campaigns', requireUuid(b.campaign_id, 'campaign_id'), 'Campaign') : null;
      for (const l of leads) {
        const c = fixed || (l.campaign_id ? await getOwned(req.db, 'campaigns', l.campaign_id, 'Campaign') : null);
        if (!c) { out.skipped.push({ id: l.id, reason: 'no_campaign' }); continue; }
        await scoreOne(req, l, c); out.done++;
      }
      break;
    }
    case 'tag': {
      const tag = validateLead({ name: 'x', tags: [b.tag] }).tags[0];
      if (!['add', 'remove'].includes(b.mode || 'add')) throw new HttpError(400, "mode must be 'add' or 'remove'");
      for (const l of leads) {
        const cur = l.tags || [];
        const next = (b.mode || 'add') === 'add' ? [...new Set([...cur, tag])] : cur.filter((t) => t !== tag);
        if (next.length > 20) { out.skipped.push({ id: l.id, reason: 'too_many_tags' }); continue; }
        must(await req.db.from('leads').update({ tags: next }).eq('id', l.id)); out.done++;
      }
      break;
    }
    default: throw new HttpError(400, 'action must be one of: delete, status, enroll, score, tag');
  }
  res.json(out);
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
  // Explicit status changes are the only way to lift do_not_contact; an unsubscribed lead can never be re-enabled.
  if (data.status && data.status !== lead.status && lead.unsubscribed_at) throw new HttpError(409, 'This lead unsubscribed; its status cannot be changed', { code: 'unsubscribed' });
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

// Kanban move: {stage, position?}. Moving to "replied" also marks the lead replied and stops its sequences.
router.patch('/:id/stage', wrap(async (req, res) => {
  const lead = await getOwned(req.db, 'leads', req.params.id, 'Lead');
  const b = req.body || {};
  if (!STAGES.includes(b.stage)) throw new HttpError(400, `stage must be one of: ${STAGES.join(', ')}`);
  let position = b.position;
  if (position !== undefined && (typeof position !== 'number' || !Number.isFinite(position))) throw new HttpError(400, 'position must be a number');
  if (position === undefined) {
    const top = must(await req.db.from('leads').select('position').eq('pipeline_stage', b.stage).order('position', { ascending: false }).limit(1));
    position = top.length ? Number(top[0].position) + 1000 : 1000;
  }
  const row = must(await req.db.from('leads').update({ pipeline_stage: b.stage, position }).eq('id', lead.id).select().single());
  // Do-not-contact / unsubscribed leads: the card moves, but status and suppression are never touched.
  if (b.stage === 'replied' && lead.status !== 'replied' && !msg.isLocked(lead)) {
    const updated = must(await req.db.from('leads').update({ status: 'replied' }).eq('id', lead.id).select().single());
    await onStatusChange(req, lead, 'replied');
    return res.json({ ...updated, pipeline_stage: 'replied', position });
  }
  res.json(row);
}));

// Everything that happened to a lead, newest first.
router.get('/:id/timeline', wrap(async (req, res) => {
  const lead = await getOwned(req.db, 'leads', req.params.id, 'Lead');
  const history = must(await req.db.from('outreach_history').select('*').eq('lead_id', lead.id));
  const messages = must(await req.db.from('generated_messages').select('*').eq('lead_id', lead.id));
  const items = [
    ...history.map((h) => ({ at: h.created_at, type: 'history', event: h.event, direction: h.direction, channel: h.channel, content: h.content, ref: h.id })),
    ...messages.map((m) => ({
      at: m.created_at, type: 'message', event: 'message_generated', channel: m.channel, step_no: m.step_no,
      approval_status: m.approval_status, send_status: m.send_status, validation_result: m.validation_result,
      content: [m.subject, m.body].filter(Boolean).join('\n\n'), ref: m.id,
    })),
  ].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  res.json(items);
}));

// Manual reply logging: marks the lead replied and stops its sequences. Body: {content?}.
router.post('/:id/replied', wrap(async (req, res) => {
  const lead = await getOwned(req.db, 'leads', req.params.id, 'Lead');
  const content = req.body && typeof req.body.content === 'string' ? req.body.content : null;
  await msg.recordReply(req.db, req.user.id, lead, { content, source: 'manual' });
  res.json(await getOwned(req.db, 'leads', lead.id, 'Lead'));
}));

router.get('/:id/history', wrap(async (req, res) => {
  const lead = await getOwned(req.db, 'leads', req.params.id, 'Lead');
  res.json(must(await req.db.from('outreach_history').select('*').eq('lead_id', lead.id).order('created_at', { ascending: false })));
}));

module.exports = router;
