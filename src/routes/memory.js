// Memory and handover: what happened with sponsors in earlier events carries over to a new event or a new committee.
// Everything shown comes from your own records (outcomes, amounts, notes); nothing is inferred.
const express = require('express');
const { HttpError, wrap, must } = require('../http');
const { requireUuid } = require('../validate');
const { getOwned } = require('./common');
const matching = require('../services/matching');
const outlog = require('../services/outlog');

const router = express.Router();
const WON = ['confirmed', 'paid', 'delivered'];
const rs = (n) => 'Rs ' + Number(n || 0).toLocaleString('en-IN');
const relation = (l) => (WON.includes(l.deal_stage) ? 'sponsor' : l.deal_stage === 'lost' || l.user_feedback === 'closed' ? 'declined' : ['replied', 'negotiating'].includes(l.deal_stage) ? 'talked' : 'contacted');

async function history(req, ev) {
  const events = must(await req.db.from('events').select('id,name,event_date,city,target_amount,created_at')).filter((e) => e.id !== ev.id);
  const out = [];
  for (const e of events) {
    const leads = must(await req.db.from('leads').select('*').eq('event_id', e.id)).filter((l) => l.deal_stage !== 'researched');
    if (!leads.length) continue;
    const notes = must(await req.db.from('deal_notes').select('lead_id,kind,body,created_at').eq('event_id', e.id)).filter((n) => n.kind === 'note' || n.kind === 'reply');
    out.push({ event: e, sponsors: leads.map((l) => ({ lead_id: l.id, company_id: l.company_id, name: l.company || l.name, tier: l.tier, relation: relation(l), stage: l.deal_stage, amount: l.deal_amount, in_kind: l.deal_in_kind, email: l.email, blocked: !!l.unsubscribed_at || l.status === 'do_not_contact', notes: notes.filter((n) => n.lead_id === l.id).slice(-3).map((n) => n.body.slice(0, 200)) })) });
  }
  out.sort((a, b) => String(b.event.event_date || b.event.created_at).localeCompare(String(a.event.event_date || a.event.created_at)));
  return out;
}

router.get('/:id/memory', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event');
  const here = new Set(must(await req.db.from('leads').select('company_id').eq('event_id', ev.id)).map((l) => l.company_id).filter(Boolean));
  const past = await history(req, ev);
  res.json({ past: past.map((p) => ({ ...p, sponsors: p.sponsors.map((s) => ({ ...s, already_here: here.has(s.company_id) })) })) });
}));

router.post('/:id/carry-over', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event'); const b = req.body || {};
  requireUuid(b.from_event_id, 'from_event_id');
  const from = await getOwned(req.db, 'events', b.from_event_id, 'Earlier event'); if (from.id === ev.id) throw new HttpError(400, 'Choose a different event to carry over from');
  const hist = (await history(req, ev)).find((h) => h.event.id === from.id); if (!hist) throw new HttpError(404, 'That event has no sponsor history to carry over');
  const want = Array.isArray(b.lead_ids) ? new Set(b.lead_ids) : null; if (want) for (const i of want) requireUuid(i, 'lead_ids');
  const picks = hist.sponsors.filter((s) => (want ? want.has(s.lead_id) : s.relation === 'sponsor'));
  const here = new Set(must(await req.db.from('leads').select('company_id').eq('event_id', ev.id)).map((l) => l.company_id).filter(Boolean));
  const added = []; const skipped = [];
  for (const s of picks) {
    if (s.blocked) { skipped.push({ name: s.name, reason: 'asked not to be contacted' }); continue; }
    if (s.company_id && here.has(s.company_id)) { skipped.push({ name: s.name, reason: 'already in this event' }); continue; }
    const old = must(await req.db.from('leads').select('*').eq('id', s.lead_id).maybeSingle()); if (!old) continue;
    const lead = must(await req.db.from('leads').insert({ user_id: req.user.id, org_id: ev.org_id, event_id: ev.id, company_id: old.company_id, name: old.name, company: old.company, job_title: old.job_title, email: old.email, industry: old.industry, location: old.location, tier: old.tier, routes: old.routes || [], source: 'carryover', evidence_url: old.evidence_url, evidence_note: old.evidence_note, deal_stage: 'researched', status: 'new' }).select().single());
    const lastTime = s.relation === 'sponsor' ? `sponsored ${from.name}${s.amount ? ' with ' + rs(s.amount) : ''}${s.in_kind ? ' (' + s.in_kind + ')' : ''}` : s.relation === 'declined' ? `declined for ${from.name}` : `was contacted for ${from.name} (${s.stage})`;
    must(await req.db.from('deal_notes').insert({ user_id: req.user.id, org_id: ev.org_id, event_id: ev.id, lead_id: lead.id, kind: 'note', body: `Carried over: ${lastTime}.${s.notes.length ? ' Earlier notes: ' + s.notes.join(' | ') : ''}`.slice(0, 4900) }));
    added.push({ lead, relation: s.relation, lastTime });
  }
  if (added.length) await matching.scoreEvent(req.db, ev, added.map((a) => a.lead));
  for (const a of added) { // scoring rewrites the reasons; put the relationship first so it is the first thing the organiser reads
    const cur = must(await req.db.from('leads').select('reasons').eq('id', a.lead.id).single()).reasons || [];
    must(await req.db.from('leads').update({ reasons: [{ text: `From your records: ${a.lastTime}`, weight: a.relation === 'sponsor' ? 25 : 0 }, ...cur] }).eq('id', a.lead.id));
  }
  await outlog.log(req.db, { userId: req.user.id, orgId: ev.org_id, eventId: ev.id, type: 'carry_over', payload: { from: from.id, added: added.length, skipped: skipped.length } });
  res.status(201).json({ added: added.length, skipped, message: added.length ? `${added.length} sponsor${added.length === 1 ? '' : 's'} carried over from ${from.name}.` : 'Nothing was carried over.' });
}));

// Handover document for a new committee: facts from your records, as Markdown (copy or save from the UI).
router.get('/:id/handover', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event');
  const leads = must(await req.db.from('leads').select('*').eq('event_id', ev.id));
  const notes = must(await req.db.from('deal_notes').select('lead_id,kind,body').eq('event_id', ev.id)).filter((n) => n.kind === 'note');
  const dels = must(await req.db.from('deliverables').select('*').eq('event_id', ev.id));
  const won = leads.filter((l) => WON.includes(l.deal_stage)); const raised = won.reduce((a, l) => a + (Number(l.deal_amount) || 0), 0);
  const contacted = leads.filter((l) => l.deal_stage !== 'researched'); const replied = leads.filter((l) => ['replied', 'negotiating', ...WON].includes(l.deal_stage));
  const md = [`# Sponsorship handover: ${ev.name}`, `${[ev.city, ev.event_date].filter(Boolean).join(', ')}`, '',
    '## Result', `- Target: ${ev.target_amount ? rs(ev.target_amount) : 'not set'}`, `- Confirmed or paid: ${rs(raised)} from ${won.length} sponsor${won.length === 1 ? '' : 's'}`, `- Contacted: ${contacted.length}; replied: ${replied.length}${contacted.length ? ` (${Math.round((replied.length / contacted.length) * 100)}%)` : ''}`, '',
    '## Sponsors who said yes', ...(won.length ? won.map((l) => `- **${l.company || l.name}** (${l.tier || 'n/a'}): ${l.deal_amount ? rs(l.deal_amount) : ''}${l.deal_in_kind ? ' ' + l.deal_in_kind : ''}, ${l.deal_stage}${l.email ? ', contact ' + l.email : ''}`) : ['- None recorded']), '',
    '## Who declined or went quiet', ...(leads.filter((l) => l.deal_stage === 'lost').map((l) => `- ${l.company || l.name}: declined`).concat(leads.filter((l) => l.deal_stage === 'contacted').map((l) => `- ${l.company || l.name}: no reply`)) || []), '',
    '## Open deliverables', ...(dels.filter((d) => d.status !== 'done').map((d) => `- ${d.title} (${leads.find((l) => l.id === d.lead_id)?.company || ''}) is ${d.status}`)), '',
    '## Notes by sponsor', ...won.concat(leads.filter((l) => !WON.includes(l.deal_stage) && notes.some((n) => n.lead_id === l.id))).flatMap((l) => { const ns = notes.filter((n) => n.lead_id === l.id); return ns.length ? [`### ${l.company || l.name}`, ...ns.map((n) => `- ${n.body}`)] : []; })].join('\n');
  res.json({ markdown: md });
}));
module.exports = router;
