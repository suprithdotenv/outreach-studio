// Pitch studio: grounded email drafts, walk-in and phone scripts per prospect. Drafts land in the review queue as pending; a human approves.
const express = require('express');
const { HttpError, wrap, must } = require('../http');
const { requireUuid, isUuid } = require('../validate');
const { getOwned } = require('./common');
const { validateMessage } = require('../services/safety');
const msg = require('../services/messaging');
const sequencer = require('../services/sequencer');
const { fillPlaceholders } = require('../services/placeholders');
const pitch = require('../services/pitch');
const brief = require('../services/brief');
const orgs = require('../services/orgs');
const outlog = require('../services/outlog');

const router = express.Router();
const KINDS = ['email', 'walkin', 'phone'];

async function makePitch(req, ev, lead, { kind = 'email', tone }) {
  const company = lead.company_id ? must(await req.db.from('companies').select('*').eq('id', lead.company_id).maybeSingle()) : null;
  const co = company || { name: lead.company || lead.name, evidence: [], routes: lead.routes || [] };
  msg.assertContactable(lead);
  const org = await orgs.current(req);
  const orgName = org.name && org.name !== 'My organisation' ? org.name : 'our team';
  const useTone = pitch.TONES.includes(tone) ? tone : (brief.SEGMENTS[ev.segment] || brief.SEGMENTS.club).tone;
  let out;
  if (kind === 'email') {
    const examples = await pitch.examplesFor(req.db, { tier: lead.tier, segment: ev.segment });
    out = await pitch.writeEmail({ event: ev, lead, company: co, tone: useTone, orgName, examples });
  } else out = pitch.script(kind, { event: ev, lead, company: co, tone: useTone, orgName });
  const profile = await sequencer.getProfile(req.db, req.user.id);
  const subject = out.subject ? fillPlaceholders(out.subject, profile) : null; const body = fillPlaceholders(out.body, profile);
  const v = await validateMessage({ subject, body });
  const fields = { subject, body, provider: out.provider, tone: useTone, facts_used: out.facts_used, reviewer_score: out.review ? out.review.score : null, example_ids: out.examples_used || [], prompt_version: out.prompt_version, original_body: null, event_id: ev.id, org_id: ev.org_id || org.id, ...msg.vFields(v) };
  const existing = must(await req.db.from('generated_messages').select('*').eq('lead_id', lead.id).eq('channel', kind).is('enrollment_id', null).neq('approval_status', 'rejected'));
  let row;
  if (existing.length) {
    if (existing[0].approval_status === 'sent') throw new HttpError(409, 'This pitch was already sent', { code: 'already_sent' });
    row = must(await req.db.from('generated_messages').update({ ...fields, approval_status: 'pending' }).eq('id', existing[0].id).select().single());
  } else {
    row = must(await req.db.from('generated_messages').insert({ user_id: req.user.id, lead_id: lead.id, campaign_id: null, channel: kind, approval_status: 'pending', attach_doc_ids: [], ...fields }).select().single());
  }
  await outlog.log(req.db, { userId: req.user.id, orgId: ev.org_id, eventId: ev.id, leadId: lead.id, companyId: lead.company_id, type: 'drafted', modelVersion: `${out.prompt_version}:${out.provider}`, payload: { kind, tone: useTone, reviewer_score: fields.reviewer_score, facts_used: out.facts_used, examples: out.examples_used || [], safety: v.result } });
  return { message: row, review: out.review || null, facts: (out.facts || []).filter((f) => (out.facts_used || []).includes(f.id)), safety: v };
}
async function loadProspect(req) {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event'); requireUuid(req.params.leadId, 'leadId');
  const lead = must(await req.db.from('leads').select('*').eq('id', req.params.leadId).eq('event_id', ev.id).maybeSingle());
  if (!lead) throw new HttpError(404, 'Prospect not found');
  return { ev, lead };
}

router.post('/:id/prospects/:leadId/pitch', wrap(async (req, res) => {
  const { ev, lead } = await loadProspect(req);
  const b = req.body || {}; const kind = b.kind || 'email';
  if (!KINDS.includes(kind)) throw new HttpError(400, `kind must be one of: ${KINDS.join(', ')}`);
  if (b.tone !== undefined && !pitch.TONES.includes(b.tone)) throw new HttpError(400, `tone must be one of: ${pitch.TONES.join(', ')}`);
  res.status(201).json(await makePitch(req, ev, lead, { kind, tone: b.tone }));
}));

// Up to 25 prospects at once (explicit ids, or the suggested portfolio). Skips ones that cannot be drafted and says why.
router.post('/:id/pitch-bulk', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event');
  const b = req.body || {}; const kind = b.kind || 'email';
  if (!KINDS.includes(kind)) throw new HttpError(400, `kind must be one of: ${KINDS.join(', ')}`);
  let leads = must(await req.db.from('leads').select('*').eq('event_id', ev.id));
  if (Array.isArray(b.lead_ids)) { if (!b.lead_ids.every(isUuid)) throw new HttpError(400, 'lead_ids must be valid ids'); leads = leads.filter((l) => b.lead_ids.includes(l.id)); }
  else if (b.portfolio) leads = leads.filter((l) => l.portfolio_role);
  else throw new HttpError(400, 'Send lead_ids or portfolio: true');
  leads = leads.filter((l) => l.deal_stage !== 'lost').slice(0, 25);
  const done = []; const skipped = [];
  for (const l of leads) {
    try { const r = await makePitch(req, ev, l, { kind, tone: b.tone }); done.push({ lead_id: l.id, message_id: r.message.id, safety: r.message.validation_result }); }
    catch (e) { if (!(e instanceof HttpError)) throw e; skipped.push({ lead_id: l.id, name: l.name, reason: e.message }); }
  }
  res.json({ drafted: done, skipped });
}));

router.get('/:id/pitches', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event');
  const rows = must(await req.db.from('generated_messages').select('*').eq('event_id', ev.id).order('created_at', { ascending: false }));
  res.json(await msg.withLeads(req.db, rows));
}));

module.exports = router;
