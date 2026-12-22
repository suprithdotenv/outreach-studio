// Team: organisations you belong to, members, invite links, and (agencies) client workspaces.
import { api } from '../api.js';
import { html, setHTML, ic, on, busy, toast, confirmDialog } from '../ui.js';

export async function mount(root) {
  const inviteToken = (/[?&]invite=([a-f0-9]+)/.exec(location.hash) || [])[1];
  if (inviteToken) { try { await api.post('/orgs/accept', { token: inviteToken }); toast('You joined the team'); } catch (e) { toast(e.message, 'err'); } history.replaceState(null, '', '#/team'); }
  let d = await api.get('/orgs/me'); let invites = [];
  const owner = () => d.members.some((m) => m.user_id === d.user_id && m.role === 'owner');
  const load = async () => { d = await api.get('/orgs/me'); invites = owner() ? await api.get(`/orgs/${d.org.id}/invites`) : []; };
  await load();
  const draw = () => setHTML(root, html`<div class="page-head"><div><h1>Team</h1><p>People who work on events with you, and your clients if you run an agency.</p></div></div>
    <section class="card card-pad section-card"><div class="row-wrap"><h2 class="grow">${d.org.name}</h2><span class="pill">${d.org.kind}</span><span class="pill">${d.org.plan} plan</span></div>
      ${d.orgs.length > 1 ? html`<div class="field"><label for="org-sw">Switch organisation</label><select class="select" id="org-sw">${d.orgs.map((o) => html`<option value="${o.id}" ${o.id === d.org.id ? 'selected' : ''}>${o.name}</option>`)}</select></div>` : ''}
      <details class="mt-2"><summary>Create another organisation</summary><form id="org-new" class="row-wrap mt-2"><input class="input" name="name" placeholder="Name, e.g. Utsav Fest" required maxlength="200" aria-label="Organisation name"><select class="select" name="kind" aria-label="Kind">${['club', 'fest', 'community', 'ngo', 'creator', 'agency', 'startup', 'business'].map((k) => html`<option>${k}</option>`)}</select><button class="btn">Create</button></form></details></section>
    <section class="card card-pad section-card"><h2>Members</h2><ul class="plain">${d.members.map((m) => html`<li class="row-wrap"><span class="grow">${m.email || 'Member'}</span><span class="pill">${m.role}</span>${owner() && m.role !== 'owner' ? html`<button type="button" class="btn btn-sm btn-danger" data-rm="${m.user_id}">Remove</button>` : ''}</li>`)}</ul>
      ${owner() ? html`<form id="inv" class="row-wrap mt-2"><input class="input grow" type="email" name="email" placeholder="Their email" required aria-label="Email to invite"><button class="btn btn-primary">Create invite link</button></form>
        <p class="muted">No email is sent. Copy the link and share it. They must sign in with the invited email.</p>
        ${invites.filter((i) => !i.accepted_at).map((i) => html`<div class="row-wrap"><span>${i.email}</span><button type="button" class="btn btn-sm" data-copy="${location.origin}/app/studio.html#/team?invite=${i.token}">${ic('copy', 'icon-sm')} Copy link</button></div>`)}` : ''}</section>
    ${d.org.kind === 'agency' || d.workspaces.length ? html`<section class="card card-pad section-card"><h2>Client workspaces</h2><p class="muted">Keep each client's events separate. Pick a workspace when you create an event.</p>
      <ul class="plain">${d.workspaces.map((w) => html`<li class="row-wrap"><span class="grow">${w.name}</span>${owner() ? html`<button type="button" class="btn btn-sm btn-danger" data-wrm="${w.id}">Remove</button>` : ''}</li>`)}</ul>
      ${owner() ? html`<form id="ws" class="row-wrap mt-2"><input class="input grow" name="name" placeholder="Client name" required maxlength="200" aria-label="Client name"><button class="btn">Add client</button></form>` : ''}</section>` : ''}`);
  draw();
  const g = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, 'err'); } };
  const re = async () => { await load(); draw(); };
  on(root, 'change', '#org-sw', g(async (e, s) => { await api.put('/orgs/active', { org_id: s.value }); await re(); toast('Switched'); }));
  on(root, 'submit', '#org-new', g(async (e, f) => { e.preventDefault(); const v = Object.fromEntries(new FormData(f)); await api.post('/orgs', v); await re(); }));
  on(root, 'submit', '#inv', g(async (e, f) => { e.preventDefault(); await api.post(`/orgs/${d.org.id}/invites`, { email: new FormData(f).get('email') }); await re(); }));
  on(root, 'submit', '#ws', g(async (e, f) => { e.preventDefault(); await api.post(`/orgs/${d.org.id}/workspaces`, { name: new FormData(f).get('name') }); await re(); }));
  on(root, 'click', '[data-copy]', (e, b) => navigator.clipboard.writeText(b.dataset.copy).then(() => toast('Invite link copied')));
  on(root, 'click', '[data-rm]', (e, b) => busy(b, g(async () => { if (await confirmDialog('Remove member', 'They will lose access to this organisation\'s events.', { danger: true, confirmText: 'Remove' })) { await api.del(`/orgs/${d.org.id}/members/${b.dataset.rm}`); await re(); } })));
  on(root, 'click', '[data-wrm]', (e, b) => busy(b, g(async () => { await api.del(`/orgs/${d.org.id}/workspaces/${b.dataset.wrm}`); await re(); })));
}
