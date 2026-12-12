#!/usr/bin/env node
// Exports a training set for the sponsor scoring model: one row per contacted prospect, with the features captured at scoring time
// (leads.feature_snapshot) and the outcomes. No names, emails or message text are exported.
//   node scripts/ml/export_dataset.js [out.csv]        (needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env)
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });
const { adminDb } = require('../../src/admin');
const { must } = require('../../src/http');
const { WON } = require('../../src/services/metrics');

const FEATURES = ['capacity', 'willingness', 'audience_overlap', 'proximity', 'reach', 'timing', 'reply', 'amount', 'evidence_n'];
const TIERS = ['micro', 'small', 'mid', 'large', 'csr']; const ROUTES = ['marketplace', 'programme', 'form', 'page', 'email', 'phone', 'walk_in'];

async function rows(admin) {
  const [leads, events] = await Promise.all(['leads', 'events'].map(async (t) => must(await admin.from(t).select('*').limit(100000))));
  const out = [];
  for (const l of leads) {
    if (!l.event_id || !l.feature_snapshot || l.deal_stage === 'researched' || l.source === 'carryover') continue; // only prospects we actually approached
    const f = l.feature_snapshot; const ev = events.find((e) => e.id === l.event_id) || {};
    const replied = ['replied', 'negotiating', ...WON].includes(l.deal_stage) || l.status === 'replied' ? 1 : 0; const yes = WON.includes(l.deal_stage) ? 1 : 0;
    out.push({ ...Object.fromEntries(FEATURES.map((k) => [k, f[k] == null ? '' : f[k]])), ...Object.fromEntries(TIERS.map((t) => [`tier_${t}`, f.tier === t ? 1 : 0])), ...Object.fromEntries(ROUTES.map((r) => [`route_${r}`, f.route_type === r ? 1 : 0])),
      segment: ev.segment || '', model_version: f.model_version || '', ask_max: l.ask_max || '', replied, yes, amount_raised: yes ? Number(l.deal_amount) || 0 : 0 });
  }
  return out;
}
async function main() {
  const admin = adminDb(); if (!admin) { console.error('No database configured (set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY).'); process.exit(1); }
  const data = await rows(admin); if (!data.length) { console.error('No contacted prospects with feature snapshots yet. Nothing to export.'); process.exit(2); }
  const cols = Object.keys(data[0]); const csv = [cols.join(','), ...data.map((r) => cols.map((c) => JSON.stringify(r[c] ?? '')).join(','))].join('\n');
  const out = process.argv.find((a, i) => i > 1 && !a.startsWith('--')) || path.join(__dirname, 'dataset.csv'); fs.writeFileSync(out, csv + '\n');
  console.log(`Wrote ${data.length} rows to ${out} (${data.filter((r) => r.replied).length} replied, ${data.filter((r) => r.yes).length} yes).`);
}
if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
module.exports = { rows, FEATURES, TIERS, ROUTES };
