// Businesses that opted in on Reachwise ("open to sponsor"). They are the warmest candidates: contact goes through the brand inbox.
const config = require('../../../config');
const { adminDb } = require('../../../admin');
const { must } = require('../../../http');

const name = 'marketplace';
const norm = (c) => String(c || '').toLowerCase().replace('bengaluru', 'bangalore').trim();

async function find(event) {
  const admin = adminDb(); if (!admin) return [];
  const rows = must(await admin.from('business_profiles').select('*').eq('open_to_sponsor', true).eq('status', 'active')).filter((b) => norm(b.city) === norm(event.city));
  return rows.map((b) => {
    const url = `${config.appUrl}/b/${b.slug}`;
    return {
      name: b.name, city: b.city, category: (b.categories || [])[0] || 'business', tier: Number(b.budget_max) > 150000 ? 'mid' : Number(b.budget_max) > 30000 ? 'small' : 'micro',
      description: b.description || null, tags: b.categories || [], open_to_sponsor: true, source: 'marketplace',
      evidence: [{ kind: 'open_to_sponsor', claim: `Opted in on Reachwise to receive sponsorship proposals${b.budget_max ? ` (up to Rs ${Number(b.budget_max).toLocaleString('en-IN')})` : ''}`, url }],
      routes: [{ type: 'marketplace', value: b.slug, source_url: url, confidence: 'high', verified: true, label: 'Reachwise brand inbox' }],
    };
  });
}
module.exports = { name, find };
