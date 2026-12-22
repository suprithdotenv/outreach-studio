// Marketplace basics: a business creates a public "open to sponsor" profile and gets a brand inbox; organisers find open businesses and send a proposal.
const express = require('express');
const rateLimit = require('express-rate-limit');
const { HttpError, wrap, must } = require('../http');
const { requireUuid } = require('../validate');
const { getOwned } = require('./common');
const { validateMessage } = require('../services/safety');
const orgs = require('../services/orgs');
const { limitsFor } = require('../services/plans');
const outlog = require('../services/outlog');
const config = require('../config');
const { adminDb } = require('../admin');

const authed = express.Router();
const norm = (c) => String(c || '').toLowerCase().replace('bengaluru', 'bangalore').trim();
const slugify = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'business';
const inr = (n) => 'Rs ' + Number(n).toLocaleString('en-IN');
const list = (v, max, len) => (Array.isArray(v) ? v.map((x) => String(x).trim().toLowerCase().slice(0, len)).filter(Boolean).slice(0, max) : undefined);
const PUBLIC = (b) => ({ id: b.id, slug: b.slug, name: b.name, city: b.city, categories: b.categories, audience: b.audience, budget_min: b.budget_min, budget_max: b.budget_max, sponsor_types: b.sponsor_types, description: b.description });

// ---- the business side ----
authed.get('/profile', wrap(async (req, res) => {
  const p = must(await req.db.from('business_profiles').select('*').eq('user_id', req.user.id).maybeSingle());
  res.json({ profile: p || null });
}));
authed.put('/profile', wrap(async (req, res) => {
  const b = req.body || {}; const patch = {};
  const str = (k, max) => { if (b[k] !== undefined) { const v = String(b[k] || '').trim().slice(0, max); patch[k] = v || null; } };
  str('name', 200); str('city', 100); str('audience', 300); str('description', 1000); str('contact_email', 254);
  const cats = list(b.categories, 10, 40); if (cats) patch.categories = cats; const types = list(b.sponsor_types, 2, 10); if (types) { if (!types.every((t) => ['cash', 'in_kind'].includes(t))) throw new HttpError(400, 'sponsor_types can be cash and in_kind'); patch.sponsor_types = types; }
  for (const k of ['budget_min', 'budget_max']) if (b[k] !== undefined) { const n = b[k] === '' || b[k] === null ? null : Number(b[k]); if (n !== null && (!Number.isFinite(n) || n < 0 || n > 1e9)) throw new HttpError(400, `${k} must be a valid amount`); patch[k] = n; }
  if (patch.budget_min != null && patch.budget_max != null && patch.budget_min > patch.budget_max) throw new HttpError(400, 'budget_min cannot be above budget_max');
  if (b.open_to_sponsor !== undefined) patch.open_to_sponsor = !!b.open_to_sponsor; if (b.status !== undefined) { if (!['active', 'paused'].includes(b.status)) throw new HttpError(400, 'status must be active or paused'); patch.status = b.status; }
  const mine = must(await req.db.from('business_profiles').select('*').eq('user_id', req.user.id).maybeSingle());
  if (mine) return res.json({ profile: must(await req.db.from('business_profiles').update(patch).eq('id', mine.id).select().single()) });
  if (!patch.name || !patch.city) throw new HttpError(400, 'Business name and city are required');
  let slug = slugify(patch.name); for (let i = 0; i < 5 && must(await req.db.from('business_profiles').select('id').eq('slug', slug).maybeSingle()); i++) slug = `${slugify(patch.name).slice(0, 44)}-${Math.random().toString(36).slice(2, 6)}`;
  res.status(201).json({ profile: must(await req.db.from('business_profiles').insert({ user_id: req.user.id, slug, categories: [], sponsor_types: ['cash'], ...patch }).select().single()) });
}));
authed.get('/inbox', wrap(async (req, res) => {
  const p = must(await req.db.from('business_profiles').select('id').eq('user_id', req.user.id).maybeSingle()); if (!p) return res.json({ proposals: [] });
  const rows = must(await req.db.from('proposals').select('*').eq('business_profile_id', p.id).order('created_at', { ascending: false }));
  // the organiser's event is in another account; read just the public facts of it with the service role, scoped to these proposals
  const admin = adminDb(); const evs = rows.length ? must(await admin.from('events').select('id,name,city,event_date,segment,audience,target_amount,offer').in('id', rows.map((r) => r.event_id).filter(Boolean))) : [];
  res.json({ proposals: rows.map((r) => { const e = evs.find((x) => x.id === r.event_id); return { id: r.id, status: r.status, pitch: r.pitch, ask_amount: r.ask_amount, match_score: r.match_score, created_at: r.created_at, event: e ? { name: e.name, city: e.city, date: e.event_date, segment: e.segment, audience_size: e.audience && e.audience.size, offer: e.offer } : null }; }) });
}));
authed.patch('/inbox/:id', wrap(async (req, res) => {
  requireUuid(req.params.id, 'id'); const st = (req.body || {}).status; if (!['seen', 'interested', 'declined'].includes(st)) throw new HttpError(400, 'status must be seen, interested or declined');
  const p = must(await req.db.from('business_profiles').select('id').eq('user_id', req.user.id).maybeSingle()); if (!p) throw new HttpError(404, 'Proposal not found');
  const row = must(await req.db.from('proposals').update({ status: st }).eq('id', req.params.id).eq('business_profile_id', p.id).select().maybeSingle()); if (!row) throw new HttpError(404, 'Proposal not found');
  if (row.event_id && st !== 'seen') { // the organiser sees the answer in the deal room
    const admin = adminDb(); const ev = must(await admin.from('events').select('id,user_id').eq('id', row.event_id).maybeSingle());
    const lead = ev ? must(await admin.from('leads').select('*').eq('event_id', ev.id).eq('source_ref', row.business_profile_id).maybeSingle()) : null;
    if (lead) { must(await admin.from('leads').update({ deal_stage: st === 'interested' ? 'replied' : 'lost' }).eq('id', lead.id)); must(await admin.from('deal_notes').insert({ user_id: ev.user_id, org_id: lead.org_id, event_id: ev.id, lead_id: lead.id, kind: 'note', body: `The business marked your proposal "${st}" in the Reachwise brand inbox.` })); }
  }
  res.json(row);
}));

// ---- the organiser side ----
authed.get('/businesses', wrap(async (req, res) => {
  const q = req.query; const city = norm(q.city); const cat = String(q.category || '').toLowerCase().trim(); const text = String(q.q || '').toLowerCase().trim();
  let rows = must(await req.db.from('business_profiles').select('*').eq('open_to_sponsor', true).eq('status', 'active'));
  if (city) rows = rows.filter((b) => norm(b.city) === city);
  if (cat) rows = rows.filter((b) => (b.categories || []).some((c) => c.includes(cat)));
  if (text) rows = rows.filter((b) => `${b.name} ${b.description || ''} ${b.audience || ''}`.toLowerCase().includes(text));
  res.json({ businesses: rows.slice(0, 50).map(PUBLIC) });
}));

authed.post('/events/:id/propose', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event'); const b = req.body || {};
  if (b.slug && !b.business_profile_id) { const f = must(await req.db.from('business_profiles').select('id').eq('slug', String(b.slug)).eq('open_to_sponsor', true).eq('status', 'active').maybeSingle()); if (!f) throw new HttpError(404, 'Business not found'); b.business_profile_id = f.id; }
  requireUuid(b.business_profile_id, 'business_profile_id');
  const org = await orgs.current(req); if (!limitsFor(org.plan).marketplaceSend) throw new HttpError(402, 'Your plan does not include marketplace proposals', { code: 'plan_limit' });
  const biz = must(await req.db.from('business_profiles').select('*').eq('id', b.business_profile_id).eq('open_to_sponsor', true).eq('status', 'active').maybeSingle()); if (!biz) throw new HttpError(404, 'Business not found');
  if (biz.user_id === req.user.id) throw new HttpError(400, 'You cannot send a proposal to your own business');
  if (!ev.name || ev.name === 'Untitled event') throw new HttpError(400, 'Give your event a name first', { code: 'brief_incomplete' });
  let ask = b.ask_amount === undefined || b.ask_amount === null || b.ask_amount === '' ? null : Number(b.ask_amount);
  if (ask !== null && (!Number.isFinite(ask) || ask <= 0 || ask > 1e9)) throw new HttpError(400, 'ask_amount must be a positive amount');
  if (ask === null && biz.budget_max && ev.target_amount) ask = Math.min(Number(biz.budget_max), Math.max(Number(biz.budget_min) || 0, Math.round(Number(ev.target_amount) * 0.15 / 500) * 500));
  const a = ev.audience || {}; const offer = (ev.offer || []).slice(0, 3).join(', ');
  const pitch = typeof b.pitch === 'string' && b.pitch.trim() ? b.pitch.trim() : [`Hello ${biz.name} team,`, '',
    `We are organising ${ev.name}${ev.city ? ' in ' + ev.city : ''}${ev.event_date ? ' on ' + ev.event_date : ''}${a.size ? ` for about ${Number(a.size).toLocaleString('en-IN')} people` : ''}. Since you are open to sponsoring events, we thought it could suit you.`,
    ask ? `We would value your support of around ${inr(ask)}${biz.sponsor_types && biz.sponsor_types.includes('in_kind') ? ', or support in kind' : ''}.` : 'We would value your support, in cash or in kind.', offer ? `In return we can offer ${offer}.` : '', '', 'Happy to share our deck and answer any questions.', '', 'Thank you,', '[Your name]'].filter((x, i, arr) => x !== '' || arr[i - 1] !== '').join('\n');
  if (pitch.length > 4000) throw new HttpError(400, 'The proposal is too long (up to 4000 characters)');
  const v = await validateMessage({ body: pitch }); if (v.result !== 'PASS') throw new HttpError(400, 'The proposal failed the safety check and was not sent', { validation: v });
  const dup = must(await req.db.from('proposals').select('id').eq('business_profile_id', biz.id).eq('event_id', ev.id).maybeSingle()); if (dup) throw new HttpError(409, 'You already sent this business a proposal for this event', { code: 'already_sent' });
  const kw = (biz.categories || []).filter((c) => JSON.stringify(a.interests || []).toLowerCase().includes(c)).length;
  const score = Math.min(100, 40 + kw * 20 + (norm(biz.city) === norm(ev.city) ? 20 : 0) + (ask && biz.budget_max && ask <= biz.budget_max ? 15 : 0));
  const row = must(await req.db.from('proposals').insert({ business_profile_id: biz.id, user_id: req.user.id, org_id: ev.org_id, event_id: ev.id, match_score: score, pitch, ask_amount: ask }).select().single());
  // it also shows up in the event as a prospect in the deal room, marked contacted
  const existing = b.lead_id ? (requireUuid(b.lead_id, 'lead_id'), must(await req.db.from('leads').select('*').eq('id', b.lead_id).eq('event_id', ev.id).maybeSingle())) : null;
  const lead = existing ? must(await req.db.from('leads').update({ deal_stage: 'contacted', status: 'contacted', source_ref: biz.id }).eq('id', existing.id).select().single()) : must(await req.db.from('leads').insert({ user_id: req.user.id, org_id: ev.org_id, event_id: ev.id, name: biz.name, company: biz.name, job_title: 'Brand inbox', location: biz.city, industry: (biz.categories || [])[0] || null, source: 'marketplace', source_ref: biz.id, deal_stage: 'contacted', status: 'contacted', routes: [{ type: 'marketplace', value: biz.slug, confidence: 'high', verified: true, label: 'Reachwise brand inbox' }], evidence_url: `${config.appUrl}/b/${biz.slug}`, evidence_note: 'Opted in to receive sponsorship proposals on Reachwise' }).select().single());
  await outlog.log(req.db, { userId: req.user.id, orgId: ev.org_id, eventId: ev.id, leadId: lead.id, type: 'sent', modelVersion: 'marketplace-v1', payload: { channel: 'marketplace', score } });
  res.status(201).json({ proposal: { id: row.id, status: row.status, match_score: score, ask_amount: ask }, lead_id: lead.id });
}));

// ---- public page for a business profile (no contact details; proposals go through Reachwise) ----
const pub = express.Router();
pub.use(rateLimit({ windowMs: 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false, handler: (req, res) => res.status(429).type('text').send('Too many requests') }));
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
pub.get('/:slug', wrap(async (req, res) => {
  const db = adminDb(); const slug = String(req.params.slug || '');
  const page = (status, body, title) => res.status(status).set({ 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'", 'Cache-Control': 'public, max-age=60' }).type('html')
    .send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>body{font-family:system-ui,sans-serif;background:#F6F7FB;color:#0B1020;margin:0;padding:24px}main{max-width:640px;margin:0 auto;background:#fff;border-radius:14px;padding:28px}.m{color:#5b6070}.b{display:inline-block;background:#EEF0FF;color:#4338ca;border-radius:99px;padding:2px 10px;margin:2px;font-size:13px}a.btn{display:inline-block;background:#4f46e5;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none}</style></head><body><main>${body}</main></body></html>`);
  if (!db || !/^[a-z0-9-]{1,60}$/.test(slug)) return page(404, '<h1>Not found</h1>', 'Not found');
  const b = must(await db.from('business_profiles').select('*').eq('slug', slug).eq('open_to_sponsor', true).eq('status', 'active').maybeSingle());
  if (!b) return page(404, '<h1>Not found</h1><p class="m">This profile is not open to proposals.</p>', 'Not found');
  page(200, `<h1>${esc(b.name)}</h1><p class="m">${esc(b.city)} · Open to sponsor</p>${(b.categories || []).map((c) => `<span class="b">${esc(c)}</span>`).join('')}
${b.description ? `<p>${esc(b.description)}</p>` : ''}${b.audience ? `<p><b>Audience we like:</b> ${esc(b.audience)}</p>` : ''}${b.budget_max ? `<p><b>Typical support:</b> ${esc(inr(b.budget_min || 0))} to ${esc(inr(b.budget_max))} (${esc((b.sponsor_types || []).join(', ').replace('_', ' '))})</p>` : ''}
<p><a class="btn" href="${esc(config.appUrl)}/app/#/discover">Organising an event? Send a proposal</a></p><p class="m">Proposals are delivered to this business through Reachwise.</p>`, `${b.name} - open to sponsor`);
}));
module.exports = { authed, pub };
