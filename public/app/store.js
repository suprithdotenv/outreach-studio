// Small shared state: settings, provider status, dashboard counts. Views call refresh() after mutations.
import { api } from './api.js';
import { emit } from './ui.js';

export const store = { settings: null, status: null, counts: null, campaigns: null };

export async function loadBoot() {
  const [settings, status, counts] = await Promise.all([api.get('/settings'), api.get('/email/status'), api.get('/dashboard')]);
  Object.assign(store, { settings, status, counts });
  store.isAdmin = await api.get('/admin/me').then(() => true, () => false);
  return store;
}
export async function refresh(parts = ['counts']) {
  const jobs = {
    counts: () => api.get('/dashboard').then((v) => { store.counts = v; }),
    settings: () => api.get('/settings').then((v) => { store.settings = v; }),
    status: () => api.get('/email/status').then((v) => { store.status = v; }),
  };
  await Promise.all(parts.map((p) => jobs[p] && jobs[p]().catch(() => {})));
  emit('app:changed');
}

// Onboarding checklist derived from real data: settings -> import leads -> create campaign -> approve -> send.
export function onboarding() {
  const s = store.status, c = store.counts || {};
  const steps = [
    { key: 'settings', title: 'Complete sender settings', text: 'Sender name, email and the physical address required in every email footer.', done: !!(s && s.profile_ready), href: '#/settings', cta: 'Open settings' },
    { key: 'leads', title: 'Import your leads', text: 'Upload a CSV or add a lead by hand.', done: (c.leads || 0) > 0, href: '#/leads', cta: 'Add leads' },
    { key: 'campaign', title: 'Create a campaign', text: 'Define your audience and build a multi-step sequence.', done: !!store.campaignCount, href: '#/campaigns', cta: 'New campaign' },
    { key: 'approve', title: 'Review and approve a message', text: 'Every message passes a safety check and your approval.', done: (c.approved || 0) + (c.sent || 0) > 0, href: '#/queue', cta: 'Open review queue' },
    { key: 'send', title: 'Send your first message', text: 'Send by email provider, or open in your mail app.', done: (c.sent || 0) + (c.emails_sent || 0) > 0, href: '#/queue', cta: 'Go to queue' },
  ];
  const done = steps.filter((x) => x.done).length;
  return { steps, done, pct: Math.round((done / steps.length) * 100) };
}
export async function loadCampaignCount() {
  try { store.campaignCount = (await api.get('/campaigns')).length; } catch (e) { /* ignore */ }
}
