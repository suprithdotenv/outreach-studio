// Hash router. Routes: #/dashboard, #/leads, #/pipeline, #/campaigns, #/campaigns/:id, #/queue, #/inbox, #/analytics, #/settings
import { setHTML, html, skelCards, skelTable, errorState, on, emit } from './ui.js';

const ROUTES = [
  { path: 'dashboard', mod: './views/dashboard.js', nav: 'dashboard', title: 'Dashboard', skel: 'cards' },
  { path: 'events', mod: './views/events.js', nav: 'events', title: 'Events', skel: 'table' },
  { path: 'events/:id', mod: './views/event.js', nav: 'events', title: 'Event brief', skel: 'cards' },
  { path: 'events/:id/prospects', mod: './views/prospects.js', nav: 'events', title: 'Sponsors', skel: 'table' },
  { path: 'events/:id/pitch', mod: './views/pitches.js', nav: 'events', title: 'Pitches', skel: 'table' },
  { path: 'events/:id/docs', mod: './views/docs.js', nav: 'events', title: 'Documents', skel: 'table' },
  { path: 'events/:id/deals', mod: './views/deals.js', nav: 'events', title: 'Deal room', skel: 'cards' },
  { path: 'events/:id/deliver', mod: './views/deliver.js', nav: 'events', title: 'Deliverables', skel: 'cards' },
  { path: 'events/:id/report', mod: './views/report.js', nav: 'events', title: 'Reports', skel: 'cards' },
  { path: 'events/:id/memory', mod: './views/memory.js', nav: 'events', title: 'Memory', skel: 'cards' },
  { path: 'marketplace', mod: './views/marketplace.js', nav: 'marketplace', title: 'Marketplace', skel: 'cards' },
  { path: 'pricing', mod: './views/pricing.js', nav: 'pricing', title: 'Plans', skel: 'cards' },
  { path: 'admin', mod: './views/admin.js', nav: 'admin', title: 'Metrics', skel: 'cards' },
  { path: 'team', mod: './views/team.js', nav: 'team', title: 'Team', skel: 'cards' },
  { path: 'discover', mod: './views/discover.js', nav: 'discover', title: 'Find people', skel: 'cards' },
  { path: 'leads', mod: './views/leads.js', nav: 'leads', title: 'Leads', skel: 'table' },
  { path: 'leads/:id', mod: './views/leads.js', nav: 'leads', title: 'Leads', skel: 'table' },
  { path: 'pipeline', mod: './views/pipeline.js', nav: 'pipeline', title: 'Pipeline', skel: 'cards' },
  { path: 'campaigns', mod: './views/campaigns.js', nav: 'campaigns', title: 'Campaigns', skel: 'cards' },
  { path: 'campaigns/:id', mod: './views/campaignEditor.js', nav: 'campaigns', title: 'Campaign', skel: 'table' },
  { path: 'queue', mod: './views/queue.js', nav: 'queue', title: 'Review queue', skel: 'table' },
  { path: 'inbox', mod: './views/inbox.js', nav: 'inbox', title: 'Replies', skel: 'table' },
  { path: 'analytics', mod: './views/analytics.js', nav: 'analytics', title: 'Analytics', skel: 'cards' },
  { path: 'settings', mod: './views/settings.js', nav: 'settings', title: 'Settings', skel: 'table' },
];
let current = null, seq = 0;

export function parse(hash) {
  const parts = (hash || '').replace(/^#\/?/, '').split('?')[0].split('/').filter(Boolean);
  if (!parts.length) return { route: ROUTES[0], params: {} };
  for (const r of ROUTES) {
    const rp = r.path.split('/');
    if (rp.length !== parts.length) continue;
    const params = {};
    if (rp.every((seg, i) => (seg[0] === ':' ? ((params[seg.slice(1)] = decodeURIComponent(parts[i])), true) : seg === parts[i]))) return { route: r, params };
  }
  return { route: ROUTES[0], params: {}, notFound: true };
}
export const go = (path) => { location.hash = '#/' + path; };

export function start(view, { onRoute }) {
  const render = async () => {
    const my = ++seq;
    const { route, params, notFound } = parse(location.hash);
    if (notFound) { location.replace('#/dashboard'); return; }
    if (current && current.destroy) { try { current.destroy(); } catch (e) { /* ignore */ } }
    current = null;
    view.classList.remove('enter');
    // A fresh root per navigation: delegated listeners attached by a view die with its root.
    const root = document.createElement('div');
    root.className = 'view-root';
    view.replaceChildren(root);
    setHTML(root, route.skel === 'table' ? html`<div class="page-head"><span class="skel skel-line" data-css="--w:220px"></span></div>${skelTable()}` : html`<div class="page-head"><span class="skel skel-line" data-css="--w:220px"></span></div>${skelCards()}`);
    onRoute(route, params);
    try {
      const mod = await import(route.mod);
      if (my !== seq) return;
      const inst = await mod.mount(root, params);
      if (my !== seq) { if (inst && inst.destroy) inst.destroy(); return; }
      current = inst || null;
      view.classList.add('enter');
      view.focus({ preventScroll: true });
      window.scrollTo({ top: 0 });
    } catch (e) {
      if (my !== seq) return;
      console.error(e);
      setHTML(root, errorState(e.message || 'Could not load this page.'));
      on(root, 'click', '[data-act="retry"]', () => render());
    }
    emit('app:route');
  };
  window.addEventListener('hashchange', render);
  render();
  return render;
}
