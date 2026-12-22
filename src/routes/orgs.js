// Organisations, members (owner|member), invites and workspaces (an agency's clients).
const express = require('express');
const crypto = require('crypto');
const { HttpError, wrap, must } = require('../http');
const { requireUuid } = require('../validate');
const orgs = require('../services/orgs');
const { adminDb } = require('../admin');

const router = express.Router();
const str = (v, max, label, req = true) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) { if (req) throw new HttpError(400, `${label} is required`); return null; }
  if (s.length > max) throw new HttpError(400, `${label} is too long`);
  return s;
};
const asOwner = async (req) => {
  requireUuid(req.params.id, 'id');
  const org = await orgs.current(req);
  const mine = must(await req.db.from('org_members').select('role').eq('org_id', req.params.id).eq('user_id', req.user.id).maybeSingle());
  if (!mine) throw new HttpError(404, 'Organisation not found');
  if (mine.role !== 'owner') throw new HttpError(403, 'Only the owner can do this');
  return org;
};

router.get('/me', wrap(async (req, res) => {
  const org = await orgs.current(req);
  const [members, workspaces, mine] = await Promise.all([
    req.db.from('org_members').select('user_id,role,email,created_at').eq('org_id', org.id),
    req.db.from('workspaces').select('*').eq('org_id', org.id).order('created_at', { ascending: true }),
    req.db.from('org_members').select('org_id').eq('user_id', req.user.id),
  ]);
  const ids = must(mine).map((m) => m.org_id);
  const all = ids.length ? must(await req.db.from('organisations').select('id,name,kind,plan').in('id', ids)) : [];
  res.json({ org, members: must(members), workspaces: must(workspaces), orgs: all, user_id: req.user.id });
}));

router.put('/active', wrap(async (req, res) => {
  const id = (req.body || {}).org_id; requireUuid(id, 'org_id');
  const m = must(await req.db.from('org_members').select('org_id').eq('org_id', id).eq('user_id', req.user.id).maybeSingle());
  if (!m) throw new HttpError(404, 'Organisation not found');
  await orgs.setActive(req, id);
  res.json({ ok: true });
}));

router.post('/', wrap(async (req, res) => { // an extra organisation (for example a second club, or an agency account)
  const b = req.body || {};
  const kind = orgs.KINDS.includes(b.kind) ? b.kind : 'club';
  const org = must(await req.db.from('organisations').insert({ owner_id: req.user.id, name: str(b.name, 200, 'Name'), kind, city: str(b.city, 100, 'City', false) }).select().single());
  await orgs.setActive(req, org.id);
  res.status(201).json(org);
}));

router.patch('/:id', wrap(async (req, res) => {
  await asOwner(req);
  const b = req.body || {}; const patch = {};
  if (b.name !== undefined) patch.name = str(b.name, 200, 'Name');
  if (b.kind !== undefined) { if (!orgs.KINDS.includes(b.kind)) throw new HttpError(400, 'Invalid kind'); patch.kind = b.kind; }
  if (b.city !== undefined) patch.city = str(b.city, 100, 'City', false);
  res.json(must(await req.db.from('organisations').update(patch).eq('id', req.params.id).select().single()));
}));

router.get('/:id/invites', wrap(async (req, res) => {
  await asOwner(req);
  res.json(must(await req.db.from('org_invites').select('id,email,role,token,accepted_at,created_at').eq('org_id', req.params.id).order('created_at', { ascending: false })));
}));
router.post('/:id/invites', wrap(async (req, res) => {
  await asOwner(req);
  const email = str((req.body || {}).email, 254, 'Email').toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address');
  const org = must(await req.db.from('organisations').select('plan').eq('id', req.params.id).single()); const lim = require('../services/plans').limitsFor(org.plan);
  const seats = must(await req.db.from('org_members').select('user_id').eq('org_id', req.params.id)).length + must(await req.db.from('org_invites').select('id,accepted_at').eq('org_id', req.params.id)).filter((i) => !i.accepted_at).length;
  if (seats >= lim.team) throw new HttpError(402, `Your ${lim.label} plan allows ${lim.team} team member${lim.team === 1 ? '' : 's'}. Upgrade to invite more.`, { code: 'plan_limit', limit: 'team' });
  const token = crypto.randomBytes(24).toString('hex');
  const row = must(await req.db.from('org_invites').insert({ org_id: req.params.id, email, token, invited_by: req.user.id }).select().single());
  res.status(201).json({ ...row, accept_path: `/app/#/team?invite=${token}` }); // no email is sent: the owner shares this link
}));

// The invited person accepts while signed in with the invited email. Service role: the invitee is not yet a member (trust boundary).
router.post('/accept', wrap(async (req, res) => {
  const token = str((req.body || {}).token, 100, 'Invite token');
  const admin = adminDb(); if (!admin) throw new HttpError(503, 'Invites are not configured on this server');
  const inv = must(await admin.from('org_invites').select('*').eq('token', token).maybeSingle());
  if (!inv || inv.accepted_at) throw new HttpError(404, 'This invite is invalid or was already used');
  const email = String(req.user.email || '').toLowerCase();
  if (email !== inv.email) throw new HttpError(403, `This invite was sent to ${inv.email}. Sign in with that email to accept it.`);
  const dup = must(await admin.from('org_members').select('org_id').eq('org_id', inv.org_id).eq('user_id', req.user.id).maybeSingle());
  if (!dup) must(await admin.from('org_members').insert({ org_id: inv.org_id, user_id: req.user.id, role: inv.role, email }));
  must(await admin.from('org_invites').update({ accepted_at: new Date().toISOString() }).eq('id', inv.id));
  await orgs.setActive(req, inv.org_id);
  res.json({ ok: true, org_id: inv.org_id });
}));

router.delete('/:id/members/:userId', wrap(async (req, res) => {
  await asOwner(req); requireUuid(req.params.userId, 'userId');
  if (req.params.userId === req.user.id) throw new HttpError(400, 'The owner cannot be removed');
  must(await req.db.from('org_members').delete().eq('org_id', req.params.id).eq('user_id', req.params.userId));
  res.status(204).end();
}));

router.post('/:id/workspaces', wrap(async (req, res) => {
  const org = await asOwner(req);
  const { limitsFor } = require('../services/plans');
  const lim = limitsFor(org.plan);
  const count = must(await req.db.from('workspaces').select('id').eq('org_id', req.params.id)).length;
  if (count >= lim.workspaces) throw new HttpError(402, `Your ${lim.label} plan allows ${lim.workspaces} client workspace${lim.workspaces === 1 ? '' : 's'}. Upgrade to add more.`, { code: 'plan_limit', limit: 'workspaces' });
  res.status(201).json(must(await req.db.from('workspaces').insert({ org_id: req.params.id, name: str((req.body || {}).name, 200, 'Name') }).select().single()));
}));
router.delete('/:id/workspaces/:wid', wrap(async (req, res) => {
  await asOwner(req); requireUuid(req.params.wid, 'wid');
  must(await req.db.from('workspaces').delete().eq('id', req.params.wid).eq('org_id', req.params.id));
  res.status(204).end();
}));

module.exports = router;
