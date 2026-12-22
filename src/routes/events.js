// Events = the organiser's brief ("event profile"). Chat-style builder with segment presets; every other module reads this profile.
const express = require('express');
const { HttpError, wrap, must } = require('../http');
const { requireUuid } = require('../validate');
const { getOwned } = require('./common');
const brief = require('../services/brief');
const orgs = require('../services/orgs');
const { limitsFor } = require('../services/plans');
const outlog = require('../services/outlog');

const router = express.Router();
const view = (ev) => ({ event: ev, next: brief.nextQuestion(ev), reality: brief.realityCheck(ev) });
const chatPush = (ev, role, text) => [...(ev.chat || []), { role, text: String(text).slice(0, 2000), at: new Date().toISOString() }].slice(-60);

router.get('/presets', (req, res) => res.json(brief.SEGMENT_KEYS.map((k) => ({ key: k, ...brief.SEGMENTS[k] }))));

router.get('/', wrap(async (req, res) => {
  const rows = must(await req.db.from('events').select('*').order('created_at', { ascending: false }));
  const leads = must(await req.db.from('leads').select('id,event_id,deal_stage,deal_amount').in('event_id', rows.length ? rows.map((e) => e.id) : ['00000000-0000-0000-0000-000000000000']));
  res.json(rows.map((e) => {
    const mine = leads.filter((l) => l.event_id === e.id);
    return { ...e, prospects: mine.length, confirmed: mine.filter((l) => ['confirmed', 'paid', 'delivered'].includes(l.deal_stage)).length,
      raised: mine.filter((l) => ['confirmed', 'paid', 'delivered'].includes(l.deal_stage)).reduce((a, l) => a + (Number(l.deal_amount) || 0), 0) };
  }));
}));

router.post('/', wrap(async (req, res) => {
  const b = req.body || {};
  const org = await orgs.current(req);
  const lim = limitsFor(org.plan);
  const open = must(await req.db.from('events').select('id,status').eq('org_id', org.id)).filter((e) => e.status !== 'archived').length;
  if (open >= lim.events) throw new HttpError(402, `The ${lim.label} plan allows ${lim.events} active event${lim.events === 1 ? '' : 's'}. Archive one or upgrade.`, { code: 'plan_limit', limit: 'events' });
  const segment = brief.SEGMENT_KEYS.includes(b.segment) ? b.segment : 'club';
  const preset = brief.SEGMENTS[segment];
  if (b.workspace_id) { requireUuid(b.workspace_id, 'workspace_id'); const w = must(await req.db.from('workspaces').select('id').eq('id', b.workspace_id).eq('org_id', org.id).maybeSingle()); if (!w) throw new HttpError(400, 'Workspace not found'); }
  const prof = must(await req.db.from('profiles').select('city').eq('id', req.user.id).maybeSingle());
  const name = typeof b.name === 'string' && b.name.trim() ? b.name.trim().slice(0, 200) : 'Untitled event';
  const row = must(await req.db.from('events').insert({
    user_id: req.user.id, org_id: org.id, workspace_id: b.workspace_id || null, name, segment, city: (prof && prof.city) || org.city || 'Bangalore',
    offer: preset.offers.slice(0, 2), field_confidence: { segment: 1, city: 0.5 }, chat: [{ role: 'assistant', text: preset.opener, at: new Date().toISOString() }],
  }).select().single());
  res.status(201).json(view(row));
}));

router.get('/:id', wrap(async (req, res) => res.json(view(await getOwned(req.db, 'events', req.params.id, 'Event')))));

router.delete('/:id', wrap(async (req, res) => {
  await getOwned(req.db, 'events', req.params.id, 'Event');
  must(await req.db.from('events').delete().eq('id', req.params.id));
  res.status(204).end();
}));

// Direct edits by the user (forms next to the chat). Treated as corrections: confidence 1 and logged for learning.
router.patch('/:id', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event');
  const b = req.body || {};
  const patch = brief.sanitize(b);
  if (b.status && ['draft', 'active', 'done', 'archived'].includes(b.status)) patch.status = b.status;
  if (!Object.keys(patch).length) throw new HttpError(400, 'Nothing to update');
  const fields = Object.keys(patch).filter((k) => k !== 'status');
  const next = { ...patch };
  for (const k of ['offer', 'constraints', 'credibility']) if (patch[k]) next[k] = patch[k]; // explicit edit replaces the list
  if (patch.audience) next.audience = { ...(ev.audience || {}), ...patch.audience };
  next.field_confidence = { ...(ev.field_confidence || {}), ...Object.fromEntries(fields.map((k) => [k, 1])) };
  const row = must(await req.db.from('events').update(next).eq('id', ev.id).select().single());
  if (fields.length) await outlog.log(req.db, { userId: req.user.id, orgId: ev.org_id, eventId: ev.id, type: 'corrected', modelVersion: 'brief-v1', payload: { fields, before: Object.fromEntries(fields.map((k) => [k, ev[k]])), after: Object.fromEntries(fields.map((k) => [k, row[k]])) } });
  res.json(view(row));
}));

async function absorb(req, ev, message, role = 'user') {
  const { patch, conf, source } = await brief.extract(message, ev);
  const upd = brief.applyPatch(ev, patch, conf);
  const merged = { ...ev, ...upd };
  const next = brief.nextQuestion(merged);
  const reality = brief.realityCheck(merged);
  const reply = next ? next.question : 'That is enough to start. Review the profile on the right, then find sponsors.';
  upd.chat = chatPush({ ...ev, chat: chatPush(ev, role, message) }, 'assistant', reply + (reality ? `\n\nReality check: ${reality.message}` : ''));
  const row = must(await req.db.from('events').update(upd).eq('id', ev.id).select().single());
  await outlog.log(req.db, { userId: req.user.id, orgId: ev.org_id, eventId: ev.id, type: 'brief_turn', modelVersion: `brief-v1:${source}`, payload: { fields: Object.keys(patch), source } });
  return { ...view(row), extracted: Object.keys(patch), source };
}

router.post('/:id/turn', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event');
  const msg = typeof (req.body || {}).message === 'string' ? req.body.message.trim() : '';
  if (!msg) throw new HttpError(400, 'Write a message');
  if (msg.length > 2000) throw new HttpError(400, 'Message is too long (max 2000 characters)');
  res.json(await absorb(req, ev, msg));
}));

// Pre-fill from pasted text (last year's deck, a sponsor list or a college page). Text only: the server never fetches user-supplied URLs.
router.post('/:id/import', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event');
  const text = typeof (req.body || {}).text === 'string' ? req.body.text.trim() : '';
  if (text.length < 20) throw new HttpError(400, 'Paste at least a few lines of text');
  if (text.length > 20000) throw new HttpError(400, 'Text is too long (max 20000 characters)');
  res.json(await absorb(req, ev, text.slice(0, 4000), 'user'));
}));

// Queue a research job (runs in the worker). Hints: "no big brands", "more like <company>".
router.post('/:id/discover', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event');
  const b = req.body || {};
  const org = await orgs.current(req);
  const monthGone = Date.now() - new Date(org.credits_period_start).getTime() >= 30 * 24 * 3600 * 1000;
  if (org.credits <= 0 && !monthGone) throw new HttpError(402, 'You are out of research credits for this month. Upgrade your plan or top up.', { code: 'no_credits' });
  const active = must(await req.db.from('research_jobs').select('id,status').eq('event_id', ev.id)).find((j) => ['queued', 'running'].includes(j.status));
  if (active) throw new HttpError(409, 'A search for this event is already running', { code: 'job_running', job_id: active.id });
  const params = { count: Math.max(1, Math.min(25, parseInt(b.count, 10) || 10)), hint: typeof b.hint === 'string' ? b.hint.slice(0, 300) : '', no_big_brands: !!b.no_big_brands };
  if (b.more_like_company_id) { requireUuid(b.more_like_company_id, 'more_like_company_id'); params.more_like_company_id = b.more_like_company_id; }
  const job = must(await req.db.from('research_jobs').insert({ user_id: req.user.id, org_id: ev.org_id || org.id, event_id: ev.id, kind: 'discover', status: 'queued', params }).select().single());
  if (require('../config').devMode) require('../services/research/worker').kick();
  res.status(202).json({ id: job.id, status: job.status });
}));

router.get('/:id/prospects', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event');
  const leads = must(await req.db.from('leads').select('*').eq('event_id', ev.id));
  const ids = [...new Set(leads.map((l) => l.company_id).filter(Boolean))];
  const companies = ids.length ? must(await req.db.from('companies').select('*').in('id', ids)) : [];
  const byId = Object.fromEntries(companies.map((c) => [c.id, c]));
  const rows = leads.map((l) => ({ ...l, company_info: byId[l.company_id] || null }));
  rows.sort((a, b) => (Number(b.expected_value) || -1) - (Number(a.expected_value) || -1) || (b.lead_score || 0) - (a.lead_score || 0));
  res.json(rows);
}));

const matching = require('../services/matching');
const prospectsOf = async (req, ev) => must(await req.db.from('leads').select('*').eq('event_id', ev.id));

router.post('/:id/rescore', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event');
  const leads = await prospectsOf(req, ev);
  const done = await matching.scoreEvent(req.db, ev, leads);
  res.json({ scored: done.length });
}));

// Proposes a mix of sponsors that adds up to the target (core + stretch + exploration) and marks them on the prospects.
router.post('/:id/portfolio', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event');
  const leads = await prospectsOf(req, ev);
  const p = matching.pickPortfolio(ev, leads);
  const picked = new Map(p.picks.map((x) => [x.lead_id, x.role]));
  for (const l of leads) {
    const role = picked.get(l.id) || null;
    if ((l.portfolio_role || null) !== role) must(await req.db.from('leads').update({ portfolio_role: role }).eq('id', l.id));
  }
  await outlog.log(req.db, { userId: req.user.id, orgId: ev.org_id, eventId: ev.id, type: 'picked', modelVersion: matching.MODEL_VERSION, payload: { picks: p.picks.length, coverage: p.coverage } });
  res.json(p);
}));

// User corrections: wrong tier (needs the right tier), closed (they said no / already sponsored elsewhere), great pick. Logged for learning.
router.patch('/:id/prospects/:leadId/feedback', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event');
  requireUuid(req.params.leadId, 'leadId');
  const lead = must(await req.db.from('leads').select('*').eq('id', req.params.leadId).eq('event_id', ev.id).maybeSingle());
  if (!lead) throw new HttpError(404, 'Prospect not found');
  const b = req.body || {}; const fb = b.feedback;
  if (!['wrong_tier', 'closed', 'great', 'clear'].includes(fb)) throw new HttpError(400, 'feedback must be wrong_tier, closed, great or clear');
  const patch = { user_feedback: fb === 'clear' ? null : fb };
  if (fb === 'wrong_tier') {
    if (!Object.keys(matching.TIER_BAND).includes(b.tier)) throw new HttpError(400, 'Choose the correct tier: ' + Object.keys(matching.TIER_BAND).join(', '));
    patch.tier = b.tier;
  }
  if (fb === 'closed') patch.deal_stage = 'lost';
  if (fb === 'clear' && lead.deal_stage === 'lost') patch.deal_stage = 'researched';
  let row = must(await req.db.from('leads').update(patch).eq('id', lead.id).select().single());
  if (fb === 'wrong_tier') { await matching.scoreEvent(req.db, ev, [row]); row = must(await req.db.from('leads').select('*').eq('id', lead.id).single()); }
  await outlog.log(req.db, { userId: req.user.id, orgId: ev.org_id, eventId: ev.id, leadId: lead.id, companyId: lead.company_id, type: 'corrected', modelVersion: matching.MODEL_VERSION, payload: { feedback: fb, tier_before: lead.tier, tier_after: row.tier, features: lead.feature_snapshot } });
  res.json(row);
}));

const contacts = require('../services/contacts');
async function prospect(req) {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event'); requireUuid(req.params.leadId, 'leadId');
  const lead = must(await req.db.from('leads').select('*').eq('id', req.params.leadId).eq('event_id', ev.id).maybeSingle());
  if (!lead) throw new HttpError(404, 'Prospect not found');
  const company = lead.company_id ? must(await req.db.from('companies').select('*').eq('id', lead.company_id).maybeSingle()) : null;
  return { ev, lead, company };
}
const saveRoutes = async (req, ev, lead, routes) => {
  must(await req.db.from('leads').update({ routes }).eq('id', lead.id));
  await matching.scoreEvent(req.db, ev, [{ ...lead, routes }]); // a verified route raises the reply score
  return must(await req.db.from('leads').select('*').eq('id', lead.id).single());
};

// Verify every contact route (email: provider or MX check; pages: reachability). Results carry per-route confidence.
router.post('/:id/prospects/:leadId/verify', wrap(async (req, res) => {
  const { ev, lead, company } = await prospect(req);
  const demo = !!(company && company.source === 'demo');
  const routes = await contacts.verifyRoutes(lead.routes || [], { demo });
  const row = await saveRoutes(req, ev, lead, routes);
  await outlog.log(req.db, { userId: req.user.id, orgId: ev.org_id, eventId: ev.id, leadId: lead.id, type: 'verified', modelVersion: 'contacts-v1', payload: { routes: routes.map((r) => ({ type: r.type, verified: r.verified, confidence: r.confidence, method: r.method })) } });
  res.json({ lead: row, method: contacts.hasProvider() ? process.env.EMAIL_VERIFY_PROVIDER : 'mx', demo });
}));

// Look for more routes (official pages and published contacts only).
router.post('/:id/prospects/:leadId/find-route', wrap(async (req, res) => {
  const { ev, lead, company } = await prospect(req);
  if (!company) throw new HttpError(400, 'This prospect has no company record');
  const found = await contacts.findMoreRoutes(company, ev.city);
  const have = new Set((lead.routes || []).map((r) => r.type + '|' + r.value));
  const routes = contacts.sortRoutes([...(lead.routes || []), ...found.routes.filter((r) => !have.has(r.type + '|' + r.value))]);
  const row = await saveRoutes(req, ev, lead, routes);
  res.json({ lead: row, added: routes.length - (lead.routes || []).length, note: found.note });
}));

// The user picks which published email to send to. Invalid emails are refused; MX-only ones are allowed but flagged.
router.post('/:id/prospects/:leadId/use-email', wrap(async (req, res) => {
  const { lead } = await prospect(req);
  const r = (lead.routes || []).find((x) => x.type === 'email' && x.value === (req.body || {}).email);
  if (!r) throw new HttpError(404, 'That email is not one of this sponsor\'s published routes');
  if (r.confidence === 'invalid') throw new HttpError(400, 'That address failed verification and cannot be used', { code: 'email_invalid' });
  if (!/^https:/.test(r.source_url || '')) throw new HttpError(400, 'Only emails published on a cited page can be used', { code: 'no_source' });
  res.json(must(await req.db.from('leads').update({ email: r.value }).eq('id', lead.id).select().single()));
}));

module.exports = router;
