// Demo data for `npm run dev` (in-memory, resets on restart): a Bangalore club, fest, NGO and agency, plus businesses that are open to sponsor.
// Everything is fictional and labelled "(Demo)"; sponsors come from the demo catalog (reserved .example domains). Never runs against a real database.
const { OPEN_TO_SPONSOR } = require('./services/research/catalog');

async function seed(base) {
  const call = async (method, path, body, who) => {
    const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer dev', ...(who ? { 'X-Dev-User': who, 'X-Dev-Email': `${who}@demo.example` } : {}) };
    const r = await fetch(`${base}/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`${method} ${path} -> ${r.status} ${j.error || ''}`);
    return j;
  };
  const waitJob = async (eventId) => { for (let i = 0; i < 80; i++) { const s = await call('GET', `/events/${eventId}/prospects`); if (s.length) return s; await new Promise((r) => setTimeout(r, 150)); } return []; };
  const mk = async (org, plan, ev, count, workspace) => {
    await call('POST', '/orgs', { name: org.name, kind: org.kind, city: 'Bangalore' }); await call('POST', '/billing/dev-plan', { plan });
    let ws; if (org.workspaces) { const me = await call('GET', '/orgs/me'); for (const w of org.workspaces) await call('POST', `/orgs/${me.org.id}/workspaces`, { name: w }); ws = (await call('GET', '/orgs/me')).workspaces[0].id; }
    const e = (await call('POST', '/events', { segment: ev.segment, workspace_id: workspace || ws })).event; await call('PATCH', `/events/${e.id}`, ev.fields);
    await call('POST', `/events/${e.id}/discover`, { count }); await waitJob(e.id); return e;
  };
  await call('PUT', '/settings', { sender_name: 'Asha Rao', sender_email: 'asha@club.example', full_name: 'Asha Rao', physical_address: '1 Demo Street, Bangalore 560001', city: 'Bangalore', timezone: 'Asia/Kolkata' });
  // businesses open to sponsor (their own accounts)
  for (const b of OPEN_TO_SPONSOR) await call('PUT', '/marketplace/profile', { name: b.name + ' (Demo)', city: b.city, categories: b.categories, audience: b.audience, budget_min: b.budget_min, budget_max: b.budget_max, sponsor_types: b.sponsor_types, description: b.description, contact_email: b.contact_email }, 'brand-' + b.slug);

  const ngo = await mk({ name: 'Asha Kiran Trust (Demo)', kind: 'ngo' }, 'club', { segment: 'ngo', fields: { name: 'Digital Literacy Drive (Demo)', city: 'Bangalore', event_date: '2027-03-20', target_amount: 150000, audience: { size: 400, age: 'school children and parents', interests: ['education', 'tech'] }, offer: ['name on the programme banner', 'impact report with photos'], credibility: ['Registered trust since 2016', '12A and 80G certificates available'] } }, 10);
  const agency = await mk({ name: 'Spark Events Agency (Demo)', kind: 'agency', workspaces: ['Greenbyte Hackathon (client)', 'Run Bangalore 10K (client)'] }, 'agency', { segment: 'agency', fields: { name: 'Greenbyte Hackathon (Demo)', city: 'Bangalore', event_date: '2027-04-10', target_amount: 200000, audience: { size: 600, age: '19-24', interests: ['tech', 'coding', 'startups'] }, offer: ['title naming', 'stage branding', 'recruiting booth'] } }, 10);
  const fest = await mk({ name: 'Utsav Cultural Fest (Demo)', kind: 'fest' }, 'fest', { segment: 'fest', fields: { name: 'Utsav 2027 (Demo)', city: 'Bangalore', event_date: '2027-02-26', target_amount: 500000, audience: { size: 3000, age: '18-24', interests: ['music', 'cultural', 'food', 'student'] }, offer: ['title sponsor naming', 'stall space', 'logo on stage', 'social media posts'], credibility: ['Held for 9 years', 'About 3,000 attendees last year'] } }, 12);
  const club = await mk({ name: 'RVCE Coding Club (Demo)', kind: 'club' }, 'club', { segment: 'club', fields: { name: 'CodeSprint 2027 (Demo)', city: 'Bangalore', event_date: '2027-02-14', target_amount: 60000, audience: { size: 300, age: '18-22', interests: ['tech', 'coding', 'student'] }, offer: ['logo on banner', 'social media post', 'stall'], credibility: ['Ran 3 hackathons', '300 attendees last year'] } }, 12);
  await call('POST', `/events/${club.id}/portfolio`); // suggested portfolio
  const ps = await call('GET', `/events/${club.id}/prospects`);
  await call('POST', `/events/${club.id}/pitch-bulk`, { lead_ids: ps.slice(0, 3).map((p) => p.id) }).catch(() => {});
  await call('POST', `/events/${club.id}/documents`, { kind: 'deck' }).catch(() => {}); await call('POST', `/events/${club.id}/documents`, { kind: 'one_pager' }).catch(() => {});
  if (ps[3]) await call('PATCH', `/events/${club.id}/deals/${ps[3].id}`, { stage: 'confirmed', amount: 12000 }).catch(() => {});
  await call('PUT', '/orgs/active', { org_id: (await call('GET', '/orgs/me')).orgs.find((o) => o.name.startsWith('RVCE')).id });
  return { events: [club, fest, ngo, agency].length };
}
module.exports = { seed };
