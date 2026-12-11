// App shell: auth gate, sidebar, topbar, command palette, notices, onboarding mini-card.
import { api, currentUser, getConfig, signOut, toLogin } from './api.js';
import { html, setHTML, ic, on, $, openMenu, openCmdk, setCmdk, toast, emit, avatar, raw, closeMenu } from './ui.js';
import { store, loadBoot, refresh, onboarding, loadCampaignCount } from './store.js';
import { start, go } from './router.js';

const NAV = [
  { id: 'dashboard', label: 'Dashboard', icon: 'dashboard' },
  { id: 'leads', label: 'Leads', icon: 'users' },
  { id: 'pipeline', label: 'Pipeline', icon: 'kanban' },
  { id: 'campaigns', label: 'Campaigns', icon: 'layers', group: 'Outreach' },
  { id: 'queue', label: 'Review queue', icon: 'shield', pill: true },
  { id: 'inbox', label: 'Replies', icon: 'inbox' },
  { id: 'analytics', label: 'Analytics', icon: 'chart', group: 'Insights' },
  { id: 'settings', label: 'Settings', icon: 'settings', group: 'Account' },
];
const shell = $('#shell');
let activeNav = 'dashboard', title = 'Dashboard', user = null;

function drawSidebar() {
  const ob = onboarding();
  setHTML($('#sidebar'), html`<a class="brand" href="#/dashboard" aria-label="Reachwise home"><span class="brand-mark">${ic('arrow-up')}</span><span class="brand-text">Reachwise</span></a>
    <nav class="nav" aria-label="Main">${NAV.map((n) => html`${n.group ? html`<div class="nav-label">${n.group}</div>` : ''}<a href="#/${n.id}" data-nav="${n.id}" ${n.id === activeNav ? raw('aria-current="page"') : ''} data-tip="${n.label}">${ic(n.icon)}<span class="t">${n.label}</span>${n.pill && store.counts && store.counts.pending_review ? html`<span class="pill" aria-label="${store.counts.pending_review} pending">${store.counts.pending_review}</span>` : ''}</a>`)}</nav>
    <div class="side-foot">
      ${ob.done < ob.steps.length && !(store.settings && store.settings.onboarding_done) ? html`<a class="side-card" href="#/dashboard">
        <div class="row between"><b>Setup</b><span class="muted">${ob.done}/${ob.steps.length}</span></div><div class="progress mt-2"><i data-css="--w:${ob.pct}%"></i></div></a>` : ''}
      <button type="button" class="btn btn-ghost collapse-btn" id="collapse" aria-pressed="${String(shell.classList.contains('collapsed'))}" aria-label="Collapse sidebar">${ic('sidebar')}<span class="t brand-text">Collapse</span></button>
    </div>`);
  // tooltips only when collapsed
  $('#sidebar').querySelectorAll('[data-tip]').forEach((a) => { if (!shell.classList.contains('collapsed')) a.removeAttribute('data-tip'); });
}
function drawTopbar() {
  const st = store.status || {};
  setHTML($('#topbar'), html`<button type="button" class="btn btn-ghost btn-icon menu-btn" id="open-nav" aria-label="Open navigation">${ic('menu')}</button>
    <p class="top-title" id="page-title">${title}</p><span class="grow"></span>
    ${localStorage.getItem('devToken') ? html`<span class="badge b-warn mode-chip" data-tip="In-memory data, no real auth">Dev mode</span>` : ''}
    ${st.provider ? html`<span class="badge mode-chip ${st.provider === 'resend' ? 'b-ok' : 'b-info'}" data-tip="${st.provider === 'resend' ? 'Sending through Resend' : 'No email provider: you send manually from your mail app'}">${ic('mail', 'icon-sm')} ${st.provider === 'resend' ? 'Resend' : 'Manual send'}</span>
    <span class="badge mode-chip ${st.ai === 'anthropic' ? 'b-primary' : ''}" data-tip="${st.ai === 'anthropic' ? 'Drafts written by Claude' : 'Drafts use a fixed template, not AI'}">${ic('sparkles', 'icon-sm')} ${st.ai === 'anthropic' ? 'AI: Claude' : 'Template drafts'}</span>` : ''}
    <button type="button" class="search-btn" id="open-cmdk" aria-label="Search and commands (Ctrl+K)" aria-keyshortcuts="Control+K Meta+K">${ic('search', 'icon-sm')}<span class="st">Search...</span><span class="kbd">Ctrl K</span></button>
    <button type="button" class="btn btn-ghost btn-icon" data-theme-toggle aria-label="Toggle dark mode">${ic(window.rwTheme.get() === 'dark' ? 'sun' : 'moon')}</button>
    <button type="button" class="user-btn" id="user-btn" aria-haspopup="menu" aria-label="Account menu">${avatar(user.email)}</button>`);
}
function drawNotices() {
  const st = store.status;
  const n = $('#notices');
  if (st && !st.profile_ready && activeNav !== 'settings') {
    setHTML(n, html`<div class="banner warn" role="status" data-banner>${ic('alert')}<div class="grow"><b>Finish your sender profile to send emails.</b> Missing: ${(st.missing || []).map((m) => m.replace(/_/g, ' ')).join(', ')}. Drafting and review work without it.</div><a class="btn btn-sm" href="#/settings">Open settings</a></div>`);
    n.classList.add('notice-pad');
  } else { setHTML(n, html``); n.classList.remove('notice-pad'); }
}
const redraw = () => { drawSidebar(); drawTopbar(); drawNotices(); };

export function runAction(name) {
  store.pendingAction = name;
  const target = { 'new-lead': 'leads', 'import-csv': 'leads', 'new-campaign': 'campaigns' }[name];
  if (target && !location.hash.startsWith('#/' + target)) go(target); else emit('app:action', name);
}

async function boot() {
  const cfg = await getConfig();
  if (cfg.devMode && !localStorage.getItem('devToken')) localStorage.setItem('devToken', 'dev');
  user = await currentUser();
  if (!user) { toLogin(); return; }
  try { await loadBoot(); await loadCampaignCount(); } catch (e) { toast(e.message, 'err'); store.settings = store.settings || {}; }
  redraw();

  start($('#view'), { onRoute: (route) => { activeNav = route.nav; title = route.title; shell.classList.remove('nav-open'); redraw(); document.title = `${route.title} - Reachwise`; } });

  window.addEventListener('app:changed', redraw);
  window.addEventListener('themechange', () => { const b = $('#topbar [data-theme-toggle]'); if (b) setHTML(b, ic(window.rwTheme.get() === 'dark' ? 'sun' : 'moon')); });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openCmdk(); }
  });
  on(document, 'click', '#open-cmdk', () => openCmdk());
  on(document, 'click', '#open-nav', () => shell.classList.add('nav-open'));
  $('#side-scrim').addEventListener('click', () => shell.classList.remove('nav-open'));
  on(document, 'click', '#sidebar .nav a', () => shell.classList.remove('nav-open'));
  if (localStorage.getItem('rw-collapsed') === '1') { shell.classList.add('collapsed'); drawSidebar(); }
  on(document, 'click', '#collapse', () => { shell.classList.toggle('collapsed'); localStorage.setItem('rw-collapsed', shell.classList.contains('collapsed') ? '1' : '0'); drawSidebar(); $('#collapse').focus(); });
  on(document, 'click', '#user-btn', (e, btn) => openMenu(btn, [
    { heading: user.email },
    { label: 'Settings', icon: 'settings', onClick: () => go('settings') },
    { label: window.rwTheme.get() === 'dark' ? 'Light mode' : 'Dark mode', icon: window.rwTheme.get() === 'dark' ? 'sun' : 'moon', onClick: () => window.rwTheme.toggle() },
    { label: 'Command palette', icon: 'command', onClick: () => openCmdk() },
    { sep: true },
    { label: 'Sign out', icon: 'logout', danger: true, onClick: () => signOut() },
  ], { align: 'right' }));
  window.addEventListener('hashchange', closeMenu);

  setCmdk({
    commands: () => [
      ...NAV.map((n) => ({ group: 'Go to', label: n.label, icon: n.icon, keywords: n.id, run: () => go(n.id) })),
      { group: 'Actions', label: 'Add a lead', icon: 'plus', keywords: 'new lead create', run: () => runAction('new-lead') },
      { group: 'Actions', label: 'Import leads from CSV', icon: 'upload', keywords: 'csv upload', run: () => runAction('import-csv') },
      { group: 'Actions', label: 'Create a campaign', icon: 'layers', keywords: 'new campaign sequence', run: () => runAction('new-campaign') },
      { group: 'Actions', label: 'Toggle dark mode', icon: 'moon', keywords: 'theme light', run: () => window.rwTheme.toggle() },
      { group: 'Actions', label: 'Sign out', icon: 'logout', run: () => signOut() },
    ],
    search: async (q) => {
      const rows = await api.get('/leads?q=' + encodeURIComponent(q) + '&page=1&page_size=6');
      return rows.map((l) => ({ group: 'Leads', label: l.name, hint: l.company || l.email || '', icon: 'user', run: () => go('leads/' + l.id) }));
    },
  });
  window.__rw = { refresh, runAction };
}
boot().catch((e) => { console.error(e); toast(e.message || 'Failed to start', 'err'); });
export { refresh, redraw };
