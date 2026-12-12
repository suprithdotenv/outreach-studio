// Deal room: pipeline per event (researched > contacted > replied > negotiating > confirmed > paid > delivered), notes, suggested replies, team.
const express = require('express');
const { HttpError, wrap, must } = require('../http');
const { requireUuid } = require('../validate');
const { getOwned } = require('./common');
const msg = require('../services/messaging');
const replies = require('../services/replies');
const sequencer = require('../services/sequencer');
const outlog = require('../services/outlog');
const orgs = require('../services/orgs');
const { limitsFor } = require('../services/plans');

const router = express.Router();
const STAGES = ['researched', 'contacted', 'replied', 'negotiating', 'confirmed', 'paid', 'delivered', 'lost'];
const WON = ['confirmed', 'paid', 'delivered'];

async function gate(req, ev) { // the deal room is a paid feature beyond the free plan
  const org = await orgs.current(req);
  if (!limitsFor(org.plan).dealRoom) throw new HttpError(402, 'The deal room is part of the Club plan and above.', { code: 'plan_limit', limit: 'dealRoom' });
}
async function prospect(req) {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event'); requireUuid(req.params.leadId, 'leadId');
  const lead = must(await req.db.from('leads').select('*').eq('id', req.params.leadId).eq('event_id', ev.id).maybeSingle());
  if (!lead) throw new HttpError(404, 'Prospect not found');
  return { ev, lead };
}
const money = (v, label) => { if (v === undefined || v === null || v === '') return undefined; const n = Number(v); if (!Number.isFinite(n) || n < 0 || n > 1e9) throw new HttpError(400, `${label} must be a valid amount`); return Math.round(n); };

router.get('/:id/deals', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event'); await gate(req, ev);
  const leads = must(await req.db.from('leads').select('id,name,company,tier,fit_band,lead_score,expected_value,ask_min,ask_max,deal_stage,deal_amount,deal_in_kind,portfolio_role,email,status,updated_at').eq('event_id', ev.id));
  const stages = Object.fromEntries(STAGES.map((s) => [s, leads.filter((l) => l.deal_stage === s)]));
  const raised = leads.filter((l) => WON.includes(l.deal_stage)).reduce((a, l) => a + (Number(l.deal_amount) || 0), 0);
  const paid = leads.filter((l) => ['paid', 'delivered'].includes(l.deal_stage)).reduce((a, l) => a + (Number(l.deal_amount) || 0), 0);
  res.json({ stages: STAGES, columns: stages, raised, paid, target: ev.target_amount });
}));

router.patch('/:id/deals/:leadId', wrap(async (req, res) => {
  const { ev, lead } = await prospect(req); await gate(req, ev);
  const b = req.body || {};
  if (!STAGES.includes(b.stage)) throw new HttpError(400, `stage must be one of: ${STAGES.join(', ')}`);
  const amount = money(b.amount, 'amount'); const inKind = typeof b.in_kind === 'string' ? b.in_kind.trim().slice(0, 300) : undefined;
  const patch = { deal_stage: b.stage };
  if (amount !== undefined) patch.deal_amount = amount; if (inKind !== undefined) patch.deal_in_kind = inKind || null;
  if (WON.includes(b.stage) && !(amount || lead.deal_amount || inKind || lead.deal_in_kind)) throw new HttpError(400, 'Add the agreed amount or the in-kind support before confirming', { code: 'amount_required' });
  if (b.stage === 'lost') patch.user_feedback = lead.user_feedback || 'closed';
  // a reply (any stage past contacted) stops follow-ups; done first so the explicit stage below wins
  if (['replied', 'negotiating', 'confirmed', 'paid', 'delivered'].includes(b.stage) && lead.status !== 'replied') await msg.recordReply(req.db, req.user.id, lead, { source: 'deal_room' }).catch(() => {});
  const row = must(await req.db.from('leads').update(patch).eq('id', lead.id).select().single());
  if (b.stage !== lead.deal_stage) must(await req.db.from('deal_notes').insert({ user_id: req.user.id, org_id: ev.org_id, event_id: ev.id, lead_id: lead.id, kind: 'stage', body: `Moved from ${lead.deal_stage} to ${b.stage}${patch.deal_amount ? ` (Rs ${Number(patch.deal_amount).toLocaleString('en-IN')})` : ''}` }));
  const type = b.stage === 'confirmed' ? 'confirmed' : b.stage === 'replied' ? 'positive' : b.stage;
  await outlog.log(req.db, { userId: req.user.id, orgId: ev.org_id, eventId: ev.id, leadId: lead.id, companyId: lead.company_id, type, payload: { from: lead.deal_stage, to: b.stage, amount: patch.deal_amount ?? lead.deal_amount ?? null, tier: lead.tier, features: lead.feature_snapshot } });
  if (patch.deal_amount) await outlog.log(req.db, { userId: req.user.id, orgId: ev.org_id, eventId: ev.id, leadId: lead.id, companyId: lead.company_id, type: 'amount', payload: { amount: patch.deal_amount, asked_max: lead.ask_max } });
  res.json(row);
}));

router.get('/:id/deals/:leadId/notes', wrap(async (req, res) => {
  const { ev, lead } = await prospect(req); await gate(req, ev);
  const notes = must(await req.db.from('deal_notes').select('*').eq('lead_id', lead.id).order('created_at', { ascending: true }));
  const members = must(await req.db.from('org_members').select('user_id,email'));
  const who = Object.fromEntries(members.map((m) => [m.user_id, m.email || 'Team member']));
  res.json({ lead, notes: notes.map((n) => ({ ...n, author: who[n.user_id] || (n.user_id === req.user.id ? 'You' : 'Team member'), mine: n.user_id === req.user.id })) });
}));
router.post('/:id/deals/:leadId/notes', wrap(async (req, res) => {
  const { ev, lead } = await prospect(req); await gate(req, ev);
  const body = typeof (req.body || {}).body === 'string' ? req.body.body.trim() : '';
  if (!body || body.length > 5000) throw new HttpError(400, 'Write a note (up to 5000 characters)');
  res.status(201).json(must(await req.db.from('deal_notes').insert({ user_id: req.user.id, org_id: ev.org_id, event_id: ev.id, lead_id: lead.id, kind: 'note', body }).select().single()));
}));

// Paste their reply; get a suggested answer grounded in your brief. Saved to the thread; nothing is sent.
router.post('/:id/deals/:leadId/suggest-reply', wrap(async (req, res) => {
  const { ev, lead } = await prospect(req); await gate(req, ev);
  const incoming = typeof (req.body || {}).incoming === 'string' ? req.body.incoming.trim() : '';
  if (!incoming || incoming.length > 4000) throw new HttpError(400, 'Paste their reply (up to 4000 characters)');
  const profile = await sequencer.getProfile(req.db, req.user.id);
  const s = await replies.suggest({ event: ev, lead, incoming, sender: profile.sender_name });
  must(await req.db.from('deal_notes').insert({ user_id: req.user.id, org_id: ev.org_id, event_id: ev.id, lead_id: lead.id, kind: 'reply', body: incoming }));
  must(await req.db.from('deal_notes').insert({ user_id: req.user.id, org_id: ev.org_id, event_id: ev.id, lead_id: lead.id, kind: 'suggestion', body: s.text }));
  await outlog.log(req.db, { userId: req.user.id, orgId: ev.org_id, eventId: ev.id, leadId: lead.id, type: 'reply_suggested', modelVersion: 'replies-v1:' + s.by, payload: { intent: s.intent, safety: s.safety } });
  if (lead.deal_stage === 'contacted' || lead.deal_stage === 'researched') await msg.recordReply(req.db, req.user.id, lead, { content: incoming, source: 'deal_room' }).catch(() => {});
  res.json(s);
}));

router.get('/:id/team', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event');
  const members = ev.org_id ? must(await req.db.from('org_members').select('user_id,role,email').eq('org_id', ev.org_id)) : [];
  res.json({ members, org_id: ev.org_id });
}));

module.exports = router;
