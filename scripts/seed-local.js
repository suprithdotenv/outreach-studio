// Seeds the LOCAL in-memory dev server (npm run dev:local) with the first campaign, sender profile, lead and a LinkedIn draft.
// Data is in memory only and disappears when the server restarts. Nothing is sent: the message is left pending for review.
const BASE = process.env.BASE || 'http://localhost:3000';
const H = { 'Content-Type': 'application/json', Authorization: 'Bearer dev' };
async function call(method, path, body) {
  const r = await fetch(BASE + '/api' + path, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(j)}`);
  return j;
}
(async () => {
  const cfg = await (await fetch(BASE + '/api/config')).json();
  if (!cfg.devMode) throw new Error('Server is not in dev mode (Supabase is configured). Start it with: npm run dev:local');
  await call('PUT', '/settings', { sender_name: 'Suprith Shetty', sender_email: 'shettysuprith04@gmail.com', full_name: 'Suprith Shetty' });
  const camp = await call('POST', '/campaigns', {
    name: 'Professional Networking',
    icp_description: 'Building meaningful professional connections and thanking people for valuable learning sessions. Not a sales campaign.',
  });
  const lead = await call('POST', '/leads', {
    name: 'Rohan Patil', job_title: 'Marie Skłodowska-Curie Doctoral Researcher', industry: 'Pharmaceutics',
    location: 'United Kingdom', linkedin_url: 'https://www.linkedin.com/in/patil-rohan-/', campaign_id: camp.id,
  });
  const draft = await call('POST', '/messages/generate', { lead_id: lead.id, channel: 'linkedin', campaign_id: camp.id });
  const body = `Hi Rohan, thank you for such an amazing session! I really appreciated the insights you shared and learned a lot. Looking forward to staying connected!

Best,
Suprith`;
  const msg = await call('PUT', '/messages/' + draft.id, { body });
  console.log('Seeded:', { campaign: camp.name, lead: lead.name, message: msg.id, status: msg.approval_status, safety: msg.validation_result, provider: msg.provider });
})().catch((e) => { console.error(e.message); process.exit(1); });
