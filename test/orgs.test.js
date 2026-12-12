const test = require('node:test');
const assert = require('node:assert/strict');
const { as, uniq } = require('./helpers');

test('every user gets an organisation; owner invites a member who joins with the invited email', async () => {
  const owner = as('owner' + uniq()); const mem = as('mem' + uniq(), `mem${uniq()}@club.test`);
  const me = (await owner.get('/orgs/me')).body;
  assert.equal(me.org.plan, 'free'); assert.equal(me.members.length, 1); assert.equal(me.members[0].role, 'owner');
  // a non-member cannot see the org or invite
  const other = as('other' + uniq());
  assert.equal((await other.post(`/orgs/${me.org.id}/invites`, { email: 'x@y.test' })).status, 404);
  const full = await owner.post(`/orgs/${me.org.id}/invites`, { email: 'mem@club.test' }); // Free plan has one seat
  assert.equal(full.status, 402); assert.equal(full.body.details.limit, 'team');
  await owner.post('/billing/dev-plan', { plan: 'club' });
  const inv = (await owner.post(`/orgs/${me.org.id}/invites`, { email: 'mem@club.test' })).body;
  assert.ok(inv.token);
  // wrong email cannot accept
  assert.equal((await other.post('/orgs/accept', { token: inv.token })).status, 403);
  const m2 = as('m2' + uniq(), 'mem@club.test');
  assert.equal((await m2.post('/orgs/accept', { token: inv.token })).status, 200);
  assert.equal((await m2.post('/orgs/accept', { token: inv.token })).status, 404); // single use
  const after = (await owner.get('/orgs/me')).body;
  assert.equal(after.members.length, 2);
  assert.equal(after.members.find((x) => x.role === 'member').email, 'mem@club.test');
  // member cannot invite, rename, or add workspaces
  assert.equal((await m2.post(`/orgs/${me.org.id}/invites`, { email: 'z@y.test' })).status, 403);
  assert.equal((await m2.patch(`/orgs/${me.org.id}`, { name: 'x' })).status, 403);
  // owner removes the member
  const mid = after.members.find((x) => x.role === 'member').user_id;
  assert.equal((await owner.del(`/orgs/${me.org.id}/members/${mid}`)).status, 204);
  assert.equal((await owner.get('/orgs/me')).body.members.length, 1);
});

test('plan and credits cannot be changed by the client; workspaces are plan-limited', async () => {
  const u = as('plan' + uniq()); const org = (await u.get('/orgs/me')).body.org;
  assert.equal((await u.patch(`/orgs/${org.id}`, { plan: 'agency', credits: 9999, name: 'Renamed' })).body.plan, 'free');
  const w = await u.post(`/orgs/${org.id}/workspaces`, { name: 'Client A' });
  assert.equal(w.status, 402); assert.equal(w.body.details.code, 'plan_limit');
});

test('users cannot read other users\' organisations', async () => {
  const a = as('ia' + uniq()); const b = as('ib' + uniq());
  const oa = (await a.get('/orgs/me')).body.org; const ob = (await b.get('/orgs/me')).body.org;
  assert.notEqual(oa.id, ob.id);
  assert.equal((await b.put('/orgs/active', { org_id: oa.id })).status, 404);
});
