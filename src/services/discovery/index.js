// Pluggable discovery. Each source exports discover(icp, {limit}) -> candidates[{name, job_title, company, location, linkedin_url, evidence_url, evidence_note, source}].
// Phase 1 ships web_search; licensed-API and public-platform adapters plug in here later.
const llm = require('../llm');
const webSearch = require('./webSearch');

// DISCOVERY_STUB=1 (never in production) returns fixed fictional people so UI/e2e tests are deterministic and offline.
const stubOn = () => process.env.DISCOVERY_STUB === '1' && !require('../../config').isProduction;
const STUB = [
  { name: 'Test Founder One', job_title: 'Founder & CEO', company: 'Stub Labs', location: 'Bengaluru, India', linkedin_url: 'https://www.linkedin.com/in/test-founder-one/', evidence_url: 'https://example.com/stub/one', evidence_note: 'Stub: listed on the team page', source: 'web_search' },
  { name: 'Test Founder Two', job_title: 'Co-founder', company: 'Fixture AI', location: 'Mumbai, India', linkedin_url: null, evidence_url: 'https://example.com/stub/two', evidence_note: 'Stub: named in a funding article', source: 'web_search' },
  { name: 'Test Founder Three', job_title: 'CTO', company: 'Mock Dev Tools', location: 'Pune, India', linkedin_url: 'https://www.linkedin.com/in/test-founder-three/', evidence_url: 'https://example.com/stub/three', evidence_note: 'Stub: conference speaker page', source: 'web_search' },
];
const SOURCES = { web_search: { run: async (icp, { limit }) => (stubOn() ? STUB.map((c) => ({ ...c })).slice(0, limit) : webSearch.discover(icp, { limit })), available: () => stubOn() || llm.canSearch() } };
const available = () => Object.values(SOURCES).some((s) => s.available());

const status = () => Object.fromEntries(Object.entries(SOURCES).map(([k, s]) => [k, s.available()]));

async function discover(icp, { limit = 10, sources = ['web_search'] } = {}) {
  const active = sources.filter((k) => SOURCES[k] && SOURCES[k].available());
  if (!active.length) throw new Error('No discovery source is available. Set ANTHROPIC_API_KEY (or LLM_PROVIDER=claude-cli with the claude CLI installed) to enable AI web search.');
  const results = await Promise.allSettled(active.map((k) => SOURCES[k].run(icp, { limit })));
  const seen = new Set(); const out = [];
  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    for (const c of r.value) { const key = c.linkedin_url || `${c.name.toLowerCase()}|${(c.company || '').toLowerCase()}`; if (!seen.has(key)) { seen.add(key); out.push(c); } }
  }
  if (!out.length && results.every((r) => r.status === 'rejected')) throw results[0].reason;
  return out.slice(0, limit);
}

module.exports = { discover, status, available, stubOn };
