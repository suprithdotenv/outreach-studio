// Document kit: generate PDFs from the event profile, store them, download, and choose attachments per sponsor.
const express = require('express');
const { HttpError, wrap, must } = require('../http');
const { requireUuid, isUuid } = require('../validate');
const { getOwned } = require('./common');
const docs = require('../services/docs');
const storage = require('../services/storage');
const orgs = require('../services/orgs');
const sequencer = require('../services/sequencer');
const { limitsFor } = require('../services/plans');
const outlog = require('../services/outlog');

const router = express.Router();
const SEGMENT_KINDS = { ngo: ['deck', 'one_pager', 'agreement', 'csr_pack'], creator: ['media_kit', 'one_pager', 'agreement'] };
const kindsFor = (segment) => SEGMENT_KINDS[segment] || ['deck', 'one_pager', 'agreement'];

router.get('/events/:id/documents', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event');
  const rows = must(await req.db.from('documents').select('*').eq('event_id', ev.id).order('created_at', { ascending: false }));
  res.json({ documents: rows, kinds: kindsFor(ev.segment).map((k) => ({ kind: k, title: docs.TITLES[k] })) });
}));

router.post('/events/:id/documents', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event');
  const kind = (req.body || {}).kind;
  if (!docs.KINDS.includes(kind)) throw new HttpError(400, `kind must be one of: ${docs.KINDS.join(', ')}`);
  const org = await orgs.current(req); const lim = limitsFor(org.plan);
  const profile = await sequencer.getProfile(req.db, req.user.id);
  let lead = null;
  if (req.body.lead_id) { requireUuid(req.body.lead_id, 'lead_id'); lead = must(await req.db.from('leads').select('*').eq('id', req.body.lead_id).eq('event_id', ev.id).maybeSingle()); if (!lead) throw new HttpError(404, 'Prospect not found'); }
  const buf = docs.build(kind, { event: ev, org, profile, lead, branding: lim.branding });
  const prev = must(await req.db.from('documents').select('version').eq('event_id', ev.id).eq('kind', kind));
  const version = prev.reduce((m, d) => Math.max(m, d.version), 0) + 1;
  const row = must(await req.db.from('documents').insert({ user_id: req.user.id, org_id: ev.org_id || org.id, event_id: ev.id, kind, title: `${docs.TITLES[kind]} v${version}`, storage_path: 'pending', size_bytes: buf.length, version }).select().single());
  const p = await storage.put(`${row.org_id || 'u'}/${ev.id}/${row.id}.pdf`, buf);
  const saved = must(await req.db.from('documents').update({ storage_path: p }).eq('id', row.id).select().single());
  await outlog.log(req.db, { userId: req.user.id, orgId: ev.org_id, eventId: ev.id, type: 'document', modelVersion: 'docs-v1', payload: { kind, version } });
  res.status(201).json(saved);
}));

router.get('/documents/:id/download', wrap(async (req, res) => {
  const d = await getOwned(req.db, 'documents', req.params.id, 'Document');
  let buf; try { buf = await storage.get(d.storage_path); } catch (e) { throw new HttpError(404, 'The file is no longer available'); }
  res.set({ 'Content-Type': d.mime, 'Content-Disposition': `attachment; filename="${d.title.replace(/[^a-zA-Z0-9._ -]/g, '_')}.pdf"`, 'Cache-Control': 'private, no-store' });
  res.send(buf);
}));
router.delete('/documents/:id', wrap(async (req, res) => {
  const d = await getOwned(req.db, 'documents', req.params.id, 'Document');
  must(await req.db.from('documents').delete().eq('id', d.id));
  await storage.remove(d.storage_path).catch(() => {});
  res.status(204).end();
}));

// Which document suits this sponsor by default, and the current choice for a message.
router.get('/events/:id/prospects/:leadId/attach-suggestion', wrap(async (req, res) => {
  const ev = await getOwned(req.db, 'events', req.params.id, 'Event'); requireUuid(req.params.leadId, 'leadId');
  const lead = must(await req.db.from('leads').select('tier').eq('id', req.params.leadId).eq('event_id', ev.id).maybeSingle());
  if (!lead) throw new HttpError(404, 'Prospect not found');
  const kind = docs.defaultAttach(lead.tier, ev.segment);
  const have = kind ? must(await req.db.from('documents').select('id,title,kind,version').eq('event_id', ev.id).eq('kind', kind).order('version', { ascending: false }).limit(1))[0] || null : null;
  res.json({ kind, document: have, reason: kind ? `A ${docs.TITLES[kind].toLowerCase()} suits a ${lead.tier || 'this'} sponsor.` : 'Local businesses usually prefer a short email with no attachment.' });
}));

// The user picks what to attach per sponsor message (max 3 documents of the same event).
router.put('/messages/:id/attachments', wrap(async (req, res) => {
  const m = await getOwned(req.db, 'generated_messages', req.params.id, 'Message');
  if (m.channel !== 'email') throw new HttpError(400, 'Only emails can have attachments');
  if (m.approval_status === 'sent') throw new HttpError(409, 'Sent messages cannot be changed');
  const ids = (req.body || {}).doc_ids;
  if (!Array.isArray(ids) || ids.length > 3 || !ids.every(isUuid)) throw new HttpError(400, 'doc_ids must be a list of up to 3 document ids');
  for (const id of ids) { const d = must(await req.db.from('documents').select('id,event_id').eq('id', id).maybeSingle()); if (!d || d.event_id !== m.event_id) throw new HttpError(400, 'Documents must belong to this message\'s event'); }
  // Changing attachments changes what is sent, so approval is requested again.
  res.json(must(await req.db.from('generated_messages').update({ attach_doc_ids: ids, approval_status: m.approval_status === 'approved' ? 'pending' : m.approval_status }).eq('id', m.id).select().single()));
}));

module.exports = router;
