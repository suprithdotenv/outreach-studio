// Organisations: every user has at least one (a personal one is created on first use). Rows that teams share carry org_id.
const { must } = require('../http');

const KINDS = ['club', 'fest', 'community', 'ngo', 'creator', 'agency', 'startup', 'business'];

// The user's active organisation (profile.active_org_id if still a member, else the first membership), created if none.
async function current(req) {
  if (req._org) return req._org;
  const members = must(await req.db.from('org_members').select('org_id,role').eq('user_id', req.user.id));
  let orgId = null;
  if (members.length) {
    const prof = must(await req.db.from('profiles').select('active_org_id').eq('id', req.user.id).maybeSingle());
    const active = prof && prof.active_org_id;
    orgId = members.find((m) => m.org_id === active) ? active : members[0].org_id;
  }
  let org;
  if (orgId) org = must(await req.db.from('organisations').select('*').eq('id', orgId).single());
  else {
    org = must(await req.db.from('organisations').insert({ owner_id: req.user.id, name: 'My organisation', kind: 'club' }).select().single());
    // Real Postgres adds the owner membership by trigger; the email is stored for the members list.
  }
  if (org.plan !== 'free' && org.plan_renews_at && new Date(org.plan_renews_at) < new Date()) { // a lapsed paid plan falls back to Free (data is kept; paid features lock)
    const admin = require('../admin').adminDb();
    if (admin) { must(await admin.from('organisations').update({ plan: 'free', plan_renews_at: null }).eq('id', org.id)); org = { ...org, plan: 'free', plan_renews_at: null }; }
  }
  await setActive(req, org.id);
  const role = (members.find((m) => m.org_id === org.id) || { role: 'owner' }).role;
  req._org = { ...org, role };
  return req._org;
}

async function setActive(req, orgId) {
  const prof = must(await req.db.from('profiles').select('id,active_org_id').eq('id', req.user.id).maybeSingle());
  if (prof && prof.active_org_id === orgId) return;
  if (prof) must(await req.db.from('profiles').update({ active_org_id: orgId }).eq('id', req.user.id));
  else must(await req.db.from('profiles').insert({ id: req.user.id, active_org_id: orgId }));
}

module.exports = { current, setActive, KINDS };
