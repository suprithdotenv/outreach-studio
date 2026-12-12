// Deliverables tracker and sponsor reports (PDF + shareable link). Plan-gated; the public page reads one report by an unguessable token.
const express = require('express');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const { HttpError, wrap, must } = require('../http');
const { requireUuid, isUuid } = require('../validate');
const { getOwned } = require('./common');
const orgs = require('../services/orgs');
const { limitsFor } = require('../services/plans');
const storage = require('../services/storage');
const report = require('../services/docs/report');
const { adminDb } = require('../admin');
const config = require('../config');

const router = express.Router();
const gate = async (req, flag) => { const org = await orgs.current(req); const lim = limitsFor(org.plan); if (!lim[flag]) throw new HttpError(402, `${flag === 'reports' ? 'Sponsor reports are' : 'The deliverables tracker is'} part of the Fest / Organiser plan and above.`, { code: 'plan_limit', limit: flag }); return { org, lim }; };
const httpsOnly = (u) => { if (u == null || u === '') return null; let x; try { x = new URL(String(u)); } catch (e) { throw new HttpError(400, 'Links must be valid https:// URLs'); } if (x.protocol !== 'https:') throw new HttpError(400, 'Links must be https:// URLs'); return x.toString().slice(0, 500); };
async function prospect(req) { const ev = await getOwned(req.db, 'events', req.params.id, 'Event'); requireUuid(req.params.leadId, 'leadId'); const lead = must(await req.db.from('leads').select('*').eq('id', req.params.leadId).eq('event_id', ev.id).maybeSingle()); if (!lead) throw new HttpError(404, 'Prospect not found'); return { ev, lead }; }

// ---- deliverables ----
router.get('/:id/deliverables', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event'); await gate(req, 'deliverables');
  const sponsors = must(await req.db.from('leads').select('id,name,company,deal_stage,deal_amount,deal_in_kind').eq('event_id', ev.id).in('deal_stage', ['confirmed', 'paid', 'delivered']));
  const items = must(await req.db.from('deliverables').select('*').eq('event_id', ev.id).order('created_at', { ascending: true }));
  res.json({ sponsors, items, offer: ev.offer || [] });
}));
router.post('/:id/deliverables', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event'); await gate(req, 'deliverables'); const b = req.body || {};
  requireUuid(b.lead_id, 'lead_id'); const lead = must(await req.db.from('leads').select('id').eq('id', b.lead_id).eq('event_id', ev.id).maybeSingle()); if (!lead) throw new HttpError(404, 'Prospect not found');
  const titles = Array.isArray(b.titles) ? b.titles : b.title ? [b.title] : (b.from_offer ? ev.offer || [] : []);
  const clean = titles.map((t) => String(t).trim()).filter(Boolean).slice(0, 20); if (!clean.length || clean.some((t) => t.length > 300)) throw new HttpError(400, 'Give at least one deliverable title (up to 300 characters)');
  const existing = must(await req.db.from('deliverables').select('title').eq('lead_id', lead.id)).map((d) => d.title);
  const rows = [];
  for (const t of clean.filter((x) => !existing.includes(x))) rows.push(must(await req.db.from('deliverables').insert({ user_id: req.user.id, org_id: ev.org_id, event_id: ev.id, lead_id: lead.id, title: t, owner_label: b.owner_label ? String(b.owner_label).slice(0, 100) : null, due_date: /^\d{4}-\d{2}-\d{2}$/.test(b.due_date || '') ? b.due_date : null }).select().single()));
  res.status(201).json({ created: rows });
}));
router.patch('/:id/deliverables/:did', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event'); await gate(req, 'deliverables'); requireUuid(req.params.did, 'id'); const b = req.body || {}; const patch = {};
  if (b.status !== undefined) { if (!['todo', 'doing', 'done'].includes(b.status)) throw new HttpError(400, 'status must be todo, doing or done'); patch.status = b.status; }
  if (b.proof_url !== undefined) patch.proof_url = httpsOnly(b.proof_url);
  if (b.owner_label !== undefined) patch.owner_label = b.owner_label ? String(b.owner_label).slice(0, 100) : null;
  if (b.due_date !== undefined) patch.due_date = /^\d{4}-\d{2}-\d{2}$/.test(b.due_date || '') ? b.due_date : null;
  if (b.title !== undefined) { const t = String(b.title).trim(); if (!t || t.length > 300) throw new HttpError(400, 'Invalid title'); patch.title = t; }
  const row = must(await req.db.from('deliverables').update(patch).eq('id', req.params.did).eq('event_id', ev.id).select().maybeSingle()); if (!row) throw new HttpError(404, 'Deliverable not found');
  // when every deliverable of a confirmed/paid sponsor is done, the deal moves to delivered
  const all = must(await req.db.from('deliverables').select('status').eq('lead_id', row.lead_id));
  if (all.length && all.every((d) => d.status === 'done')) must(await req.db.from('leads').update({ deal_stage: 'delivered' }).eq('id', row.lead_id).eq('deal_stage', 'paid'));
  res.json(row);
}));
router.delete('/:id/deliverables/:did', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event'); await gate(req, 'deliverables'); requireUuid(req.params.did, 'id');
  must(await req.db.from('deliverables').delete().eq('id', req.params.did).eq('event_id', ev.id)); res.status(204).end();
}));

// ---- reports ----
const cleanStats = (s) => { const o = {}; for (const [k, v] of Object.entries(s || {}).slice(0, 12)) { if (!/^[a-z_]{1,30}$/.test(k)) continue; if (typeof v === 'number' && Number.isFinite(v) && v >= 0) o[k] = v; else if (typeof v === 'string' && v.length <= 100) o[k] = v; } return o; };
const cleanPhotos = (p) => (Array.isArray(p) ? p.slice(0, 12).map((x) => ({ url: httpsOnly(x && x.url), caption: String((x && x.caption) || '').slice(0, 200) })).filter((x) => x.url) : []);
const shareUrl = (t) => `${config.appUrl}/r/${t}`;
const withUrl = (r) => ({ ...r, share_url: r.published ? shareUrl(r.token) : null });

router.get('/:id/reports', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event'); await gate(req, 'reports');
  const rows = must(await req.db.from('event_reports').select('*').eq('event_id', ev.id).order('created_at', { ascending: false }));
  res.json({ reports: rows.map(withUrl), sponsors: must(await req.db.from('leads').select('id,name,company,deal_stage').eq('event_id', ev.id).in('deal_stage', ['confirmed', 'paid', 'delivered'])) });
}));
router.post('/:id/reports', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event'); await gate(req, 'reports'); const b = req.body || {};
  if (b.lead_id) { requireUuid(b.lead_id, 'lead_id'); if (!must(await req.db.from('leads').select('id').eq('id', b.lead_id).eq('event_id', ev.id).maybeSingle())) throw new HttpError(404, 'Prospect not found'); }
  const row = must(await req.db.from('event_reports').insert({ user_id: req.user.id, org_id: ev.org_id, event_id: ev.id, lead_id: b.lead_id || null, token: crypto.randomBytes(24).toString('base64url'), stats: cleanStats(b.stats), photos: cleanPhotos(b.photos), summary: b.summary ? String(b.summary).slice(0, 3000) : null }).select().single());
  res.status(201).json(withUrl(row));
}));
router.patch('/:id/reports/:rid', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event'); await gate(req, 'reports'); requireUuid(req.params.rid, 'id'); const b = req.body || {}; const patch = {};
  if (b.stats !== undefined) patch.stats = cleanStats(b.stats); if (b.photos !== undefined) patch.photos = cleanPhotos(b.photos);
  if (b.summary !== undefined) patch.summary = b.summary ? String(b.summary).slice(0, 3000) : null;
  if (b.published !== undefined) patch.published = !!b.published;
  const row = must(await req.db.from('event_reports').update(patch).eq('id', req.params.rid).eq('event_id', ev.id).select().maybeSingle()); if (!row) throw new HttpError(404, 'Report not found');
  res.json(withUrl(row));
}));
router.post('/:id/reports/:rid/pdf', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event'); const { org, lim } = await gate(req, 'reports'); requireUuid(req.params.rid, 'id');
  const r = must(await req.db.from('event_reports').select('*').eq('id', req.params.rid).eq('event_id', ev.id).maybeSingle()); if (!r) throw new HttpError(404, 'Report not found');
  const lead = r.lead_id ? must(await req.db.from('leads').select('*').eq('id', r.lead_id).maybeSingle()) : null;
  const dl = must(await req.db.from('deliverables').select('*').eq('event_id', ev.id)).filter((d) => !r.lead_id || d.lead_id === r.lead_id);
  const buf = report.pdf({ event: ev, report: r, deliverables: dl, sponsor: lead && (lead.company || lead.name), org, branding: lim.branding });
  const doc = must(await req.db.from('documents').insert({ user_id: req.user.id, org_id: ev.org_id || org.id, event_id: ev.id, kind: 'report', title: `Sponsor report${lead ? ' - ' + (lead.company || lead.name) : ''}`, storage_path: 'pending', size_bytes: buf.length, version: 1 }).select().single());
  const p = await storage.put(`${doc.org_id || 'u'}/${ev.id}/${doc.id}.pdf`, buf);
  must(await req.db.from('documents').update({ storage_path: p }).eq('id', doc.id));
  must(await req.db.from('event_reports').update({ document_id: doc.id }).eq('id', r.id));
  res.status(201).json({ document_id: doc.id });
}));

// ---- public report page (read-only, by token) ----
const pub = express.Router();
pub.use(rateLimit({ windowMs: 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false, handler: (req, res) => res.status(429).type('text').send('Too many requests') }));
pub.get('/:token', wrap(async (req, res) => {
  const t = String(req.params.token || ''); const db = adminDb();
  const out = (status, body, title = 'Sponsor report') => res.status(status).set({ 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'", 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer' }).type('html')
    .send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title.replace(/[<>&"]/g, '')}</title><style>body{font-family:system-ui,sans-serif;background:#F6F7FB;color:#0B1020;margin:0;padding:24px}main{max-width:720px;margin:0 auto;background:#fff;border-radius:14px;padding:28px}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:8px;border-bottom:1px solid #eee}.m{color:#5b6070}a{color:#4f46e5}</style></head><body><main>${body}</main></body></html>`);
  if (!db || !/^[A-Za-z0-9_-]{20,64}$/.test(t)) return out(404, '<h1>Report not found</h1>');
  const r = must(await db.from('event_reports').select('*').eq('token', t).eq('published', true).maybeSingle());
  if (!r) return out(404, '<h1>Report not found</h1><p class="m">This link is not active.</p>');
  const ev = must(await db.from('events').select('*').eq('id', r.event_id).maybeSingle());
  const lead = r.lead_id ? must(await db.from('leads').select('name,company').eq('id', r.lead_id).maybeSingle()) : null;
  const dl = must(await db.from('deliverables').select('title,status,proof_url,lead_id').eq('event_id', r.event_id)).filter((d) => !r.lead_id || d.lead_id === r.lead_id);
  out(200, report.html({ event: ev, report: r, deliverables: dl, sponsor: lead && (lead.company || lead.name), branding: true }), `${ev.name} sponsor report`);
}));
module.exports = { router, pub };
