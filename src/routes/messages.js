const express = require('express');
const { HttpError, wrap, must } = require('../http');
const { requireUuid, validateMessageEdit, CHANNELS } = require('../validate');
const { validateMessage } = require('../services/safety');
const llm = require('../services/llm');
const { getOwned, logHistory, BLOCKED_STATUSES } = require('./common');

const router = express.Router();
const STATUSES = ['pending', 'approved', 'rejected', 'sent'];

const vFields = (v) => ({
  validation_result: v.result, severity: v.severity, issues: v.issues,
  explanation: v.explanation, suggestion: v.suggestion,
});

function assertContactable(lead) {
  if (BLOCKED_STATUSES.includes(lead.status)) {
    throw new HttpError(409, `Lead is marked ${lead.status}; no outreach allowed`);
  }
}

async function withLeads(req, messages) {
  if (!messages.length) return messages;
  const leads = must(await req.db.from('leads').select('id,name,company,job_title,status'));
  const byId = Object.fromEntries(leads.map((l) => [l.id, l]));
  return messages.map((m) => ({ ...m, lead: byId[m.lead_id] || null }));
}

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
    .eq('lead_id', lead.id).eq('channel', b.channel).neq('approval_status', 'rejected'));
  if (existing.length) throw new HttpError(409, `A ${b.channel} message for this lead already exists (reject it to generate a new one)`);

  const gen = await llm.generateMessage({ lead, campaign, channel: b.channel });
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
  const row = must(await req.db.from('generated_messages').update({
    ...edit, approval_status: 'pending', ...vFields(v),
  }).eq('id', m.id).select().single());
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
  const m = await loadMessage(req);
  if (m.approval_status !== 'pending') throw new HttpError(409, `Only pending messages can be approved (status: ${m.approval_status})`);
  assertContactable(await getOwned(req.db, 'leads', m.lead_id, 'Lead'));
  // Always re-validate server-side at approval time; never trust stored results.
  const v = await validateMessage(m);
  const fields = vFields(v);
  if (v.result !== 'PASS') {
    must(await req.db.from('generated_messages').update(fields).eq('id', m.id));
    throw new HttpError(400, 'Message failed safety validation and cannot be approved', { validation: v });
  }
  // Atomic: only if still pending with the exact body that was validated.
  const row = must(await req.db.from('generated_messages').update({ ...fields, approval_status: 'approved' })
    .eq('id', m.id).eq('approval_status', 'pending').eq('body', m.body).select().maybeSingle());
  if (!row) throw new HttpError(409, 'Message changed while approving; reload and try again');
  res.json(row);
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
  const gen = await llm.generateMessage({ lead, campaign, channel: m.channel });
  const v = await validateMessage(gen);
  res.json(must(await req.db.from('generated_messages').update({
    subject: gen.subject, body: gen.body, provider: gen.provider, approval_status: 'pending', ...vFields(v),
  }).eq('id', m.id).select().single()));
}));

router.post('/:id/mark-sent', wrap(async (req, res) => {
  const m = await loadMessage(req);
  if (m.approval_status !== 'approved') throw new HttpError(409, 'Only approved messages can be marked as sent');
  const lead = await getOwned(req.db, 'leads', m.lead_id, 'Lead');
  assertContactable(lead);
  const v = await validateMessage(m);
  if (v.result !== 'PASS') {
    must(await req.db.from('generated_messages').update({ ...vFields(v), approval_status: 'pending' }).eq('id', m.id));
    throw new HttpError(400, 'Message failed safety validation and cannot be sent', { validation: v });
  }
  const sentAt = new Date().toISOString();
  const row = must(await req.db.from('generated_messages').update({ approval_status: 'sent', sent_at: sentAt })
    .eq('id', m.id).eq('approval_status', 'approved').eq('body', m.body).select().maybeSingle());
  if (!row) throw new HttpError(409, 'Message changed while marking as sent; reload and try again');
  await logHistory(req, {
    lead_id: lead.id, message_id: m.id, channel: m.channel, direction: 'outbound', event: 'message_sent',
    content: [m.subject, m.body].filter(Boolean).join('\n\n'),
  });
  if (['new', 'qualified', 'unqualified'].includes(lead.status)) {
    must(await req.db.from('leads').update({ status: 'contacted' }).eq('id', lead.id));
  }
  res.json(row);
}));

module.exports = router;
