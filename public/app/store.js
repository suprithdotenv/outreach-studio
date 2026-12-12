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
  const s = store.status, c = store.counts || {}, e = store.eventStats || { events: 0, prospects: 0 };
  const steps = [
    { key: 'settings', title: 'Complete sender settings', text: 'Your name, email and the address shown in the footer of every email.', done: !!(s && s.profile_ready), href: '#/settings', cta: 'Open settings' },
    { key: 'event', title: 'Describe your event', text: 'A short chat: date, audience, how much you need, what sponsors get.', done: e.events > 0, href: '#/events', cta: 'New event' },
    { key: 'find', title: 'Find sponsors', text: 'The research agent ranks who can say yes at your scale, with sources.', done: e.prospects > 0, href: e.first ? '#/events/' + e.first + '/prospects' : '#/events', cta: 'Open sponsors' },
    { key: 'approve', title: 'Review and approve a pitch', text: 'Every pitch is grounded in facts, safety-checked and needs your approval.', done: (c.approved || 0) + (c.sent || 0) > 0, href: '#/queue', cta: 'Open review queue' },
    { key: 'send', title: 'Connect Gmail and send', text: 'Send from your own address, or copy the message and send it yourself.', done: !!(s && s.gmail && s.gmail.connected) || (c.sent || 0) + (c.emails_sent || 0) > 0, href: '#/settings', cta: 'Connect Gmail' },
  ];
  const done = steps.filter((x) => x.done).length;
  return { steps, done, pct: Math.round((done / steps.length) * 100) };
}
export async function loadCampaignCount() {
  try { store.campaignCount = (await api.get('/campaigns')).length; } catch (e) { /* ignore */ }
  try { const ev = await api.get('/events'); store.eventStats = { events: ev.length, prospects: ev.reduce((a, x) => a + (x.prospects || 0), 0), first: ev[0] && ev[0].id }; } catch (e) { /* ignore */ }
}
