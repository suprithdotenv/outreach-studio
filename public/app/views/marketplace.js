// Marketplace: organisers browse businesses that are open to sponsor; businesses manage their public profile and brand inbox.
import { api } from '../api.js';
import { html, setHTML, ic, on, busy, toast, empty } from '../ui.js';

const rs = (n) => (n == null ? '' : 'Rs ' + Number(n).toLocaleString('en-IN'));
export async function mount(root) {
  let tab = 'find'; let businesses = []; let events = []; let profile = null; let inbox = []; let q = { city: 'Bangalore', category: '', q: '' };
  const load = async () => {
    const [b, e, p, i] = await Promise.all([api.get('/marketplace/businesses?' + new URLSearchParams(q)), api.get('/events'), api.get('/marketplace/profile'), api.get('/marketplace/inbox')]);
    businesses = b.businesses; events = e.events || e; profile = p.profile; inbox = i.proposals;
  };
  await load();
  const draw = () => setHTML(root, html`<div class="page-head"><div><h1>Marketplace</h1><p>Businesses that said they want to sponsor events, and your own sponsor profile.</p></div></div>
    <nav class="tabs" aria-label="Marketplace"><button type="button" class="tab" data-tab="find" aria-selected="${tab === 'find'}">Find businesses</button><button type="button" class="tab" data-tab="mine" aria-selected="${tab === 'mine'}">My business${inbox.filter((x) => x.status === 'new').length ? ` (${inbox.filter((x) => x.status === 'new').length} new)` : ''}</button></nav>
    ${tab === 'find' ? html`<form class="row-wrap mt-3" id="mk-f"><input class="input" name="city" value="${q.city}" placeholder="City" aria-label="City"><input class="input" name="category" value="${q.category}" placeholder="Category, e.g. cafe" aria-label="Category"><input class="input grow" name="q" value="${q.q}" placeholder="Search" aria-label="Search"><button class="btn">${ic('search', 'icon-sm')} Search</button></form>
      ${businesses.length ? html`<div class="kit-grid">${businesses.map((b) => html`<div class="card card-pad"><h2>${b.name}</h2><p class="muted">${b.city} · ${(b.categories || []).join(', ')}</p><p>${b.description || ''}</p><p class="muted">${b.budget_max ? `Typically ${rs(b.budget_min || 0)} to ${rs(b.budget_max)}` : ''} ${(b.sponsor_types || []).join(', ').replace('_', ' ')}</p>
        <div class="row-wrap"><select class="select" data-ev="${b.id}" aria-label="Event to propose">${events.map((e) => html`<option value="${e.id}">${e.name}</option>`)}</select><button type="button" class="btn btn-primary btn-sm" data-prop="${b.id}" ${events.length ? '' : 'disabled'}>${ic('send', 'icon-sm')} Send proposal</button></div></div>`)}</div>`
        : empty({ icon: 'search', title: 'No open businesses match', text: 'Try another category, or use the research agent on your event page to find businesses on the web.' })}`
    : html`<section class="card card-pad section-card mt-3"><h2>${profile ? 'Your sponsor profile' : 'Become open to sponsor'}</h2><p class="muted">Event organisers in your city can find you and send proposals to your inbox here. Your email stays private.</p>
      <form id="mk-p" class="form-grid">
        <div class="field"><label for="bp-name">Business name *</label><input class="input" id="bp-name" name="name" value="${profile ? profile.name : ''}" required maxlength="200"></div>
        <div class="field"><label for="bp-city">City *</label><input class="input" id="bp-city" name="city" value="${profile ? profile.city || '' : 'Bangalore'}" required></div>
        <div class="field"><label for="bp-cat">Categories (comma separated)</label><input class="input" id="bp-cat" name="categories" value="${profile ? (profile.categories || []).join(', ') : ''}" placeholder="cafe, fitness, tech"></div>
        <div class="field"><label for="bp-aud">Audience you like</label><input class="input" id="bp-aud" name="audience" value="${profile ? profile.audience || '' : ''}"></div>
        <div class="field"><label for="bp-min">Smallest sponsorship (Rs)</label><input class="input" id="bp-min" name="budget_min" type="number" min="0" value="${profile && profile.budget_min != null ? profile.budget_min : ''}"></div>
        <div class="field"><label for="bp-max">Largest sponsorship (Rs)</label><input class="input" id="bp-max" name="budget_max" type="number" min="0" value="${profile && profile.budget_max != null ? profile.budget_max : ''}"></div>
        <div class="field full"><label for="bp-desc">What you want to sponsor</label><textarea class="textarea" id="bp-desc" name="description" rows="3" maxlength="1000">${profile ? profile.description || '' : ''}</textarea></div>
        <div class="field"><label><input type="checkbox" name="cash" ${!profile || (profile.sponsor_types || []).includes('cash') ? 'checked' : ''}> Cash</label> <label><input type="checkbox" name="in_kind" ${profile && (profile.sponsor_types || []).includes('in_kind') ? 'checked' : ''}> In kind</label></div>
        <div class="field"><label><input type="checkbox" name="open" ${!profile || (profile.open_to_sponsor && profile.status === 'active') ? 'checked' : ''}> Visible to organisers</label></div>
        <div class="field full"><button class="btn btn-primary">Save profile</button> ${profile ? html`<a href="/b/${profile.slug}" target="_blank" rel="noopener noreferrer">View public page</a>` : ''}</div></form></section>
      <h2 class="mt-4">Brand inbox</h2>
      ${inbox.length ? inbox.map((p) => html`<section class="card card-pad section-card"><div class="row-wrap"><h3 class="grow">${p.event ? p.event.name : 'Event'} ${p.status === 'new' ? html`<span class="pill">New</span>` : html`<span class="pill">${p.status}</span>`}</h3><span class="muted">${p.ask_amount ? 'Asks ' + rs(p.ask_amount) : ''}${p.match_score ? ` · match ${p.match_score}` : ''}</span></div>
        <p class="muted">${p.event ? [p.event.city, p.event.date, p.event.audience_size ? p.event.audience_size + ' people' : ''].filter(Boolean).join(' · ') : ''}</p><pre class="pitch">${p.pitch}</pre>
        <div class="row-wrap"><button type="button" class="btn btn-primary btn-sm" data-ans="interested" data-id="${p.id}">Interested</button><button type="button" class="btn btn-sm" data-ans="declined" data-id="${p.id}">Not now</button></div></section>`)
        : empty({ icon: 'mail', title: 'No proposals yet', text: profile ? 'Proposals from organisers will show up here.' : 'Create your profile to start receiving proposals.' })}`}`);
  draw();
  const g = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, 'err'); } };
  on(root, 'click', '[data-tab]', (e, b) => { tab = b.dataset.tab; draw(); });
  on(root, 'submit', '#mk-f', g(async (e, f) => { e.preventDefault(); q = Object.fromEntries(new FormData(f)); await load(); draw(); }));
  on(root, 'click', '[data-prop]', (e, b) => busy(b, g(async () => { const ev = root.querySelector(`[data-ev="${b.dataset.prop}"]`).value; await api.post(`/marketplace/events/${ev}/propose`, { business_profile_id: b.dataset.prop }); toast('Proposal sent to their brand inbox'); })));
  on(root, 'submit', '#mk-p', g(async (e, f) => { e.preventDefault(); const d = Object.fromEntries(new FormData(f)); await api.put('/marketplace/profile', { name: d.name, city: d.city, audience: d.audience, description: d.description, budget_min: d.budget_min, budget_max: d.budget_max, categories: d.categories.split(',').map((x) => x.trim()).filter(Boolean), sponsor_types: [d.cash ? 'cash' : null, d.in_kind ? 'in_kind' : null].filter(Boolean), open_to_sponsor: !!d.open, status: d.open ? 'active' : 'paused' }); await load(); draw(); toast('Profile saved'); }));
  on(root, 'click', '[data-ans]', (e, b) => busy(b, g(async () => { await api.patch(`/marketplace/inbox/${b.dataset.id}`, { status: b.dataset.ans }); await load(); draw(); })));
}
