// Campaign sequences: steps, enrolment, launch/pause, and AI/template generation of step messages.
const express = require('express');
const { HttpError, wrap, must, chunk, fetchAll } = require('../http');
const { isUuid, validateSteps, LEAD_STATUSES, STAGES } = require('../validate');
const msg = require('../services/messaging');
const sequencer = require('../services/sequencer');
const { getOwned } = require('./common');

const router = express.Router();
const MAX_ENROLL = 500;
const GENERATE_CAP = 25;

// Enrol leads (already loaded) into a campaign. Skips leads that cannot be emailed.
async function enrollLeads(req, campaign, leads) {
  const db = req.db; const userId = req.user.id;
  const existing = await fetchAll(() => db.from('enrollments').select('lead_id').eq('campaign_id', campaign.id));
  const enrolled = new Set(existing.map((e) => e.lead_id));
  const suppressed = new Set((await fetchAll(() => db.from('suppressions').select('email'))).map((s) => s.email.toLowerCase()));
  const skipped = []; const rows = []; const now = new Date().toISOString();
  for (const l of leads) {
    if (enrolled.has(l.id)) skipped.push({ id: l.id, reason: 'already_enrolled' });
    else if (!l.email) skipped.push({ id: l.id, reason: 'no_email' });
    else if (msg.leadBlocked(l)) skipped.push({ id: l.id, reason: 'do_not_contact_or_replied' });
    else if (suppressed.has(l.email.toLowerCase())) skipped.push({ id: l.id, reason: 'suppressed' });
    else rows.push({ user_id: userId, campaign_id: campaign.id, lead_id: l.id, status: 'active', current_step: 1, next_send_at: now });
  }
  for (const part of chunk(rows, 100)) must(await db.from('enrollments').insert(part));
  const toTag = leads.filter((l) => rows.some((r) => r.lead_id === l.id) && !l.campaign_id).map((l) => l.id);
  for (const part of chunk(toTag, 50)) must(await db.from('leads').update({ campaign_id: campaign.id }).in('id', part));
  return { enrolled: rows.length, skipped };
}

router.get('/:id/steps', wrap(async (req, res) => {
  await getOwned(req.db, 'campaigns', req.params.id, 'Campaign');
  res.json(must(await req.db.from('sequence_steps').select('*').eq('campaign_id', req.params.id).order('step_no', { ascending: true })));
}));

// Replace the full step list (1-5 steps). step_no follows array order; step 1 always has delay 0.
router.put('/:id/steps', wrap(async (req, res) => {
  const c = await getOwned(req.db, 'campaigns', req.params.id, 'Campaign');
  const steps = validateSteps(req.body && req.body.steps);
  // Upsert on (campaign_id, step_no) first, then drop steps beyond the new length, so a failure never leaves the campaign without steps.
  const saved = must(await req.db.from('sequence_steps')
    .upsert(steps.map((s) => ({ ...s, user_id: req.user.id, campaign_id: c.id })), { onConflict: 'campaign_id,step_no' }).select());
  must(await req.db.from('sequence_steps').delete().eq('campaign_id', c.id).gt('step_no', steps.length));
  res.json(saved.sort((a, b) => a.step_no - b.step_no));
}));

// Draft counts per step and approval status (server-side, so the editor never loads every message).
router.get('/:id/message-stats', wrap(async (req, res) => {
  await getOwned(req.db, 'campaigns', req.params.id, 'Campaign');
  const rows = await fetchAll(() => req.db.from('generated_messages').select('step_no,approval_status').eq('campaign_id', req.params.id).neq('approval_status', 'rejected'), { maxPages: 100 });
  const acc = {};
  for (const r of rows) { const k = `${r.step_no}:${r.approval_status}`; acc[k] = (acc[k] || 0) + 1; }
  res.json(Object.entries(acc).map(([k, count]) => { const [step_no, approval_status] = k.split(':'); return { step_no: Number(step_no), approval_status, count }; }));
}));

// Enrol by {leadIds: [...]} or {filter: {status?, stage?, min_score?}} (max 500).
router.post('/:id/enroll', wrap(async (req, res) => {
  const c = await getOwned(req.db, 'campaigns', req.params.id, 'Campaign');
  const b = req.body || {};
  let leads = [];
  if (Array.isArray(b.leadIds)) {
    if (!b.leadIds.length || b.leadIds.length > MAX_ENROLL || !b.leadIds.every(isUuid)) throw new HttpError(400, `leadIds must be 1-${MAX_ENROLL} valid ids`);
    for (const part of chunk([...new Set(b.leadIds)], 50)) leads.push(...must(await req.db.from('leads').select('*').in('id', part)));
  } else if (b.filter && typeof b.filter === 'object') {
    const f = b.filter;
    if (f.status !== undefined && !LEAD_STATUSES.includes(f.status)) throw new HttpError(400, 'Invalid status filter');
    if (f.stage !== undefined && !STAGES.includes(f.stage)) throw new HttpError(400, 'Invalid stage filter');
    if (f.min_score !== undefined && !Number.isInteger(f.min_score)) throw new HttpError(400, 'min_score must be an integer');
    leads = await fetchAll(() => {
      let q = req.db.from('leads').select('*').order('created_at', { ascending: true });
      if (f.status) q = q.eq('status', f.status);
      if (f.stage) q = q.eq('pipeline_stage', f.stage);
      if (f.min_score !== undefined) q = q.gte('lead_score', f.min_score);
      return q;
    }, { maxPages: 1 });
    leads = leads.slice(0, MAX_ENROLL);
  } else throw new HttpError(400, 'Provide leadIds or filter');
  res.json(await enrollLeads(req, c, leads));
}));

router.post('/:id/launch', wrap(async (req, res) => {
  const c = await getOwned(req.db, 'campaigns', req.params.id, 'Campaign');
  const steps = must(await req.db.from('sequence_steps').select('id').eq('campaign_id', c.id));
  if (!steps.length) throw new HttpError(409, 'Add at least one step before launching');
  res.json(must(await req.db.from('campaigns').update({ status: 'active' }).eq('id', c.id).select().single()));
}));

router.post('/:id/pause', wrap(async (req, res) => {
  const c = await getOwned(req.db, 'campaigns', req.params.id, 'Campaign');
  res.json(must(await req.db.from('campaigns').update({ status: 'paused' }).eq('id', c.id).select().single()));
}));

// Generate pending drafts for every step of every active enrolment. Safe to call repeatedly:
// existing messages are kept, and at most GENERATE_CAP are created per call (see `remaining`).
// FAIL drafts are still stored (pending, cannot be approved) so the user can edit them.
router.post('/:id/generate', wrap(async (req, res) => {
  const c = await getOwned(req.db, 'campaigns', req.params.id, 'Campaign');
  const steps = must(await req.db.from('sequence_steps').select('*').eq('campaign_id', c.id).order('step_no', { ascending: true }));
  if (!steps.length) throw new HttpError(409, 'Add at least one step first');
  const enrollments = await fetchAll(() => req.db.from('enrollments').select('*').eq('campaign_id', c.id).eq('status', 'active').order('created_at', { ascending: true }));
  const messages = await fetchAll(() => req.db.from('generated_messages').select('*').eq('campaign_id', c.id).neq('approval_status', 'rejected'));
  const leadIds = [...new Set(enrollments.map((e) => e.lead_id))];
  const leads = {};
  for (const part of chunk(leadIds, 50)) must(await req.db.from('leads').select('*').in('id', part)).forEach((l) => { leads[l.id] = l; });
  const out = { created: 0, failed_safety: 0, existing: 0, remaining: 0 };
  const t0 = Date.now();
  for (const e of enrollments) {
    const lead = leads[e.lead_id];
    if (!lead || msg.leadBlocked(lead)) continue;
    for (const step of steps) {
      const mine = messages.filter((m) => m.enrollment_id === e.id);
      const have = mine.find((m) => m.step_no === step.step_no);
      if (have) { out.existing++; continue; }
      if (out.created >= GENERATE_CAP || Date.now() - t0 > 8000) { out.remaining++; continue; }
      const prev = mine.find((m) => m.step_no === step.step_no - 1);
      const made = await sequencer.generateStepMessage(req.db, req.user.id, { enrollment: e, lead, campaign: c, step, previous: prev || null });
      if (!made) continue;
      messages.push(made.message);
      out.created++;
      if (made.validation !== 'PASS') out.failed_safety++;
    }
  }
  res.json(out);
}));

module.exports = router;
module.exports.enrollLeads = enrollLeads;
