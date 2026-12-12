const express = require('express');
const { HttpError, wrap, must } = require('../http');
const { requireUuid, isUuid, validateMessageEdit, CHANNELS } = require('../validate');
const { validateMessage } = require('../services/safety');
const llm = require('../services/llm');
const msg = require('../services/messaging');
const sequencer = require('../services/sequencer');
const { getOwned, logHistory } = require('./common');

const router = express.Router();
const STATUSES = ['pending', 'approved', 'rejected', 'sent'];

const { vFields, assertContactable } = msg;

const LINKEDIN_NOTE_MAX = 200; // connection-note limit; drafts are kept within it so they work for non-connections too
// Optional free-text purpose of the message ("thank him for the session"). Treated as untrusted data by the LLM prompt.
function optContext(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string') throw new HttpError(400, 'context must be text');
  const t = v.trim();
  if (t.length > 500) throw new HttpError(400, 'context must be at most 500 characters');
  return t || null;
}

const withLeads = (req, messages) => msg.withLeads(req.db, messages);

async function loadMessage(req) {
  return getOwned(req.db, 'generated_messages', req.params.id, 'Message');
}

router.get('/', wrap(async (req, res) => {
  let q = req.db.from('generated_messages').select('*');
  if (req.query.status !== undefined) {
    if (!STATUSES.includes(req.query.status)) throw new HttpError(400, 'Invalid status filter');
    q = q.eq('approval_status', req.query.status);
  }
  res.json(await withLeads(req, must(await q.order('created_at', { ascending: false }))));
}));

router.post('/generate', wrap(async (req, res) => {
  const b = req.body || {};
  requireUuid(b.lead_id, 'lead_id');
  if (!CHANNELS.includes(b.channel)) throw new HttpError(400, `channel must be one of: ${CHANNELS.join(', ')}`);
  const lead = await getOwned(req.db, 'leads', b.lead_id, 'Lead');
  assertContactable(lead);
  const cid = b.campaign_id || lead.campaign_id || null;
  let campaign = null;
  if (cid) { requireUuid(cid, 'campaign_id'); campaign = await getOwned(req.db, 'campaigns', cid, 'Campaign'); }

  const existing = must(await req.db.from('generated_messages').select('id,approval_status')
    .eq('lead_id', lead.id).eq('channel', b.channel).is('enrollment_id', null).neq('approval_status', 'rejected'));
  if (existing.length) throw new HttpError(409, `A ${b.channel} message for this lead already exists (reject it to generate a new one)`);
  if (b.channel === 'email') { // a one-off email next to an active sequence would double-email the lead
    const active = must(await req.db.from('enrollments').select('id').eq('lead_id', lead.id).in('status', ['active', 'paused']).limit(1));
    if (active.length) throw new HttpError(409, 'This lead is in an active sequence; use or edit its sequence draft instead of writing a one-off email', { code: 'in_sequence' });
  }

  const profile = await sequencer.getProfile(req.db, req.user.id);
  const context = optContext(b.context);
  const gen = await llm.generateMessage({ lead, campaign, channel: b.channel, profile, context, maxChars: b.channel === 'linkedin' ? LINKEDIN_NOTE_MAX : null });
  const v = await validateMessage(gen);
  const row = must(await req.db.from('generated_messages').insert({
    user_id: req.user.id, lead_id: lead.id, campaign_id: campaign ? campaign.id : null,
    channel: b.channel, subject: gen.subject, body: gen.body, provider: gen.provider,
    approval_status: 'pending', ...vFields(v),
  }).select().single());
  res.status(201).json(row);
}));

router.get('/:id', wrap(async (req, res) => {
  const [m] = await withLeads(req, [await loadMessage(req)]);
  res.json(m);
}));

router.put('/:id', wrap(async (req, res) => {
  const m = await loadMessage(req);
  if (m.approval_status === 'sent') throw new HttpError(409, 'Sent messages cannot be edited');
  const edit = validateMessageEdit(req.body, m.channel);
  const v = await validateMessage(edit);
  // Keep the AI's original text the first time a person edits it: draft vs final pairs show what users really want.
  const patch = { ...edit, approval_status: 'pending', ...vFields(v) };
  if (m.original_body == null && m.provider !== undefined && edit.body !== m.body) patch.original_body = m.body;
  const row = must(await req.db.from('generated_messages').update(patch).eq('id', m.id).select().single());
  if (patch.original_body) await require('../services/outlog').log(req.db, { userId: req.user.id, orgId: m.org_id || null, eventId: m.event_id || null, leadId: m.lead_id, type: 'edited', modelVersion: m.prompt_version || m.provider, payload: { channel: m.channel, before_chars: m.body.length, after_chars: edit.body.length } });
  res.json(row);
}));

router.post('/:id/validate', wrap(async (req, res) => {
  const m = await loadMessage(req);
  const v = await validateMessage(m);
  const patch = vFields(v);
  if (m.approval_status === 'approved' && v.result === 'FAIL') patch.approval_status = 'pending';
  res.json(must(await req.db.from('generated_messages').update(patch).eq('id', m.id).select().single()));
}));

router.post('/:id/approve', wrap(async (req, res) => {
  res.json(await msg.approveMessage(req.db, req.user.id, await loadMessage(req)));
}));

// Approve up to 100 messages; FAIL / blocked ones are skipped with a reason, never approved.
router.post('/approve-bulk', wrap(async (req, res) => {
  const ids = req.body && req.body.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 100 || !ids.every(isUuid)) throw new HttpError(400, 'ids must be 1-100 valid ids');
  const approved = []; const skipped = [];
  for (const id of [...new Set(ids)]) {
    try {
      const m = must(await req.db.from('generated_messages').select('*').eq('id', id).maybeSingle());
      if (!m) { skipped.push({ id, reason: 'Message not found' }); continue; }
      approved.push((await msg.approveMessage(req.db, req.user.id, m)).id);
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      skipped.push({ id, reason: e.message, status: e.status });
    }
  }
  res.json({ approved, skipped });
}));

router.post('/:id/reject', wrap(async (req, res) => {
  const m = await loadMessage(req);
  if (!['pending', 'approved'].includes(m.approval_status)) throw new HttpError(409, `Cannot reject a ${m.approval_status} message`);
  res.json(must(await req.db.from('generated_messages').update({ approval_status: 'rejected' }).eq('id', m.id).select().single()));
}));

router.post('/:id/regenerate', wrap(async (req, res) => {
  const m = await loadMessage(req);
  if (m.approval_status === 'sent') throw new HttpError(409, 'Sent messages cannot be regenerated');
  const lead = await getOwned(req.db, 'leads', m.lead_id, 'Lead');
  assertContactable(lead);
  const campaign = m.campaign_id ? await getOwned(req.db, 'campaigns', m.campaign_id, 'Campaign') : null;
  if (m.approval_status === 'rejected') {
    const others = must(await req.db.from('generated_messages').select('id')
      .eq('lead_id', lead.id).eq('channel', m.channel).neq('approval_status', 'rejected'));
    if (others.length) throw new HttpError(409, 'Another message for this lead and channel already exists');
  }
  const profile = await sequencer.getProfile(req.db, req.user.id);
  const gen = await llm.generateMessage({ lead, campaign, channel: m.channel, profile, context: optContext((req.body || {}).context), maxChars: m.channel === 'linkedin' ? LINKEDIN_NOTE_MAX : null });
  const v = await validateMessage(gen);
  res.json(must(await req.db.from('generated_messages').update({
    subject: gen.subject, body: gen.body, provider: gen.provider, approval_status: 'pending', ...vFields(v),
  }).eq('id', m.id).select().single()));
}));

// Records that the user sent the message themselves (LinkedIn copy-paste, or the mailto/copy fallback for email).
// Email goes through the full send guard (daily limit, suppression, safety, footer requirements).
router.post('/:id/mark-sent', wrap(async (req, res) => {
  const m = await loadMessage(req);
  if (m.approval_status !== 'approved') throw new HttpError(409, 'Only approved messages can be marked as sent');
  const lead = await getOwned(req.db, 'leads', m.lead_id, 'Lead');
  assertContactable(lead);
  if (m.channel === 'email') {
    const out = await sequencer.sendMessage(req.db, req.user.id, m, { confirm: true });
    if (!out.ok) throw new HttpError(out.status, out.error, { code: out.code, validation: out.validation, missing: out.missing });
    return res.json(out.message);
  }
  const v = await validateMessage(m);
  if (v.result !== 'PASS') {
    must(await req.db.from('generated_messages').update({ ...vFields(v), approval_status: 'pending' }).eq('id', m.id));
    throw new HttpError(400, 'Message failed safety validation and cannot be sent', { validation: v });
  }
  const sentAt = new Date().toISOString();
  const row = must(await req.db.from('generated_messages').update({ approval_status: 'sent', send_status: 'sent', sent_at: sentAt })
    .eq('id', m.id).eq('approval_status', 'approved').eq('body', m.body).select().maybeSingle());
  if (!row) throw new HttpError(409, 'Message changed while marking as sent; reload and try again');
  await logHistory(req, {
    lead_id: lead.id, message_id: m.id, channel: m.channel, direction: 'outbound', event: 'message_sent',
    content: [m.subject, m.body].filter(Boolean).join('\n\n'),
  });
  const patch = {};
  if (['new', 'qualified', 'unqualified'].includes(lead.status)) patch.status = 'contacted';
  if ((lead.pipeline_stage || 'new') === 'new') patch.pipeline_stage = 'contacted';
  if ((lead.deal_stage || 'researched') === 'researched') patch.deal_stage = 'contacted';
  if (Object.keys(patch).length) must(await req.db.from('leads').update(patch).eq('id', lead.id));
  res.json(row);
}));

module.exports = router;
