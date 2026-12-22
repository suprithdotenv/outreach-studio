// Research agent: gathers candidate sponsors from pluggable sources, caches them in the shared `companies` table,
// and attaches the best ones to the event as prospects (leads). Runs inside the worker (service role), never in a request.
const llm = require('../llm');
const { must } = require('../../http');
const brief = require('../brief');
const credits = require('../credits');
const outlog = require('../outlog');
const demo = require('./sources/demo');
const web = require('./sources/webSearch');
const places = require('./sources/places');

const mode = () => {
  if (process.env.RESEARCH_MOCK === '1') return 'demo';
  if (llm.canSearch()) return 'web';
  return require('../../config').isProduction ? 'unavailable' : 'demo';
};
const status = () => ({ mode: mode(), places: places.available(), ai: llm.providerName(), demo: mode() === 'demo' });

const keyOf = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const cityKey = (c) => { const k = keyOf(c); return k === 'bengaluru' ? 'bangalore' : k === 'mysore' ? 'mysuru' : k; };

// Hard filters from the brief ("no alcohol brands") and the user's hint ("no big brands").
function allowed(event, c, hint = {}) {
  const hay = `${c.name} ${c.category || ''} ${c.description || ''}`.toLowerCase();
  for (const con of event.constraints || []) { const m = /^no\s+(.+?)\s+brands?$/i.exec(con); if (m && m[1].split(/\s+or\s+|,/).some((w) => w.trim() && hay.includes(w.trim().toLowerCase()))) return false; }
  if (hint.no_big_brands && ['large'].includes(c.tier)) return false;
  return true;
}
// Cheap pre-ranking used only to decide which cached/fresh companies become prospects; real scoring is in matching.js.
function preRank(event, c, hint = {}) {
  const preset = brief.SEGMENTS[event.segment] || brief.SEGMENTS.club;
  let s = preset.tiers.includes(c.tier) ? 3 : 0; if (preset.tiers[0] === c.tier) s += 1;
  const interests = (event.audience && event.audience.interests) || [];
  s += (c.tags || []).filter((t) => interests.includes(t)).length;
  if (c.tags && c.tags.includes('student')) s += 1;
  s += Math.min(3, (c.evidence || []).length);
  if (hint.more_like && c.category === hint.more_like.category) s += 3;
  return s;
}

async function gather(event, { count, hint }) {
  const errors = []; let found = [];
  const m = mode();
  if (m === 'unavailable') throw new Error('No research provider is configured. Set ANTHROPIC_API_KEY (web search) on the worker, or RESEARCH_MOCK=1 for demo data.');
  if (m === 'demo') found = found.concat(await demo.find(event));
  if (m === 'web') {
    try { found = found.concat(await web.find(event, { count: Math.ceil(count * 1.5), hint: hint.text })); } catch (e) { errors.push(`web: ${e.message}`); }
    if (places.available()) { try { found = found.concat(await places.find(event)); } catch (e) { errors.push(`places: ${e.message}`); } }
  }
  try { const mk = require('./sources/marketplace'); found = found.concat(await mk.find(event)); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') errors.push(`marketplace: ${e.message}`); }
  return { found, errors };
}

const mergeBy = (a, b, key) => { const seen = new Set(a.map(key)); return [...a, ...b.filter((x) => !seen.has(key(x)))]; };

async function upsertCompany(admin, c) {
  const name_key = keyOf(c.name); const city_key = cityKey(c.city);
  const hit = must(await admin.from('companies').select('*').eq('name_key', name_key).eq('city_key', city_key).maybeSingle());
  const evidence = mergeBy(hit ? hit.evidence : [], c.evidence || [], (e) => `${e.url}|${e.claim}`).map((e, i) => ({ ...e, id: e.id || `e${i + 1}` }));
  const routes = mergeBy(hit ? hit.routes : [], c.routes || [], (r) => `${r.type}|${r.value}`);
  const row = { name: c.name, name_key, city_key, city: c.city || null, website: c.website || (hit && hit.website) || null, category: c.category || (hit && hit.category) || null,
    tier: c.tier || (hit && hit.tier) || null, size_hint: c.size_hint || (hit && hit.size_hint) || null, description: c.description || (hit && hit.description) || null,
    tags: [...new Set([...(hit ? hit.tags || [] : []), ...(c.tags || [])])].slice(0, 12), evidence, routes, open_to_sponsor: !!(c.open_to_sponsor || (hit && hit.open_to_sponsor)), source: hit && hit.source !== c.source && hit.source === 'marketplace' ? hit.source : c.source || 'research' };
  if (hit) return must(await admin.from('companies').update({ ...row, updated_at: new Date().toISOString() }).eq('id', hit.id).select().single());
  return must(await admin.from('companies').insert(row).select().single());
}

// job = research_jobs row. Returns the result object stored on the job.
async function runJob(admin, job) {
  const event = must(await admin.from('events').select('*').eq('id', job.event_id).single());
  const p = job.params || {};
  const count = Math.max(1, Math.min(25, parseInt(p.count, 10) || 10));
  const hint = { text: typeof p.hint === 'string' ? p.hint.slice(0, 300) : '', no_big_brands: !!p.no_big_brands, more_like: null };
  if (p.more_like_company_id) hint.more_like = must(await admin.from('companies').select('*').eq('id', p.more_like_company_id).maybeSingle());

  const existing = must(await admin.from('leads').select('company_id').eq('event_id', event.id).eq('user_id', job.user_id));
  const taken = new Set(existing.map((l) => l.company_id).filter(Boolean));

  const { found, errors } = await gather(event, { count, hint });
  const rows = [];
  for (const c of found) { if (allowed(event, c, hint)) rows.push(await upsertCompany(admin, { ...c, city: c.city || event.city })); }
  // cached companies for this city also compete (this is how the shared knowledge base saves research cost)
  const cached = must(await admin.from('companies').select('*').eq('city_key', cityKey(event.city))).filter((c) => allowed(event, c, hint));
  const pool = mergeBy(rows, cached, (c) => c.id).filter((c) => !taken.has(c.id));
  pool.sort((a, b) => preRank(event, b, hint) - preRank(event, a, hint));

  let take = Math.min(count, pool.length);
  if (take > 0 && job.org_id) take = await credits.consume(admin, job.org_id, take, 'research', job.id);
  else if (take > 0 && !job.org_id) take = 0;
  const picks = pool.slice(0, take);
  const added = [];
  for (const c of picks) {
    const top = (c.evidence || [])[0];
    const lead = must(await admin.from('leads').insert({
      user_id: job.user_id, org_id: job.org_id || null, event_id: event.id, company_id: c.id, name: c.name, company: c.name, job_title: 'Sponsorship contact',
      location: c.city, industry: c.category, tier: c.tier, source: 'research', evidence_url: top ? top.url : null, evidence_note: top ? top.claim : null,
      routes: c.routes || [], deal_stage: 'researched', status: 'new',
    }).select().single());
    added.push(lead);
  }
  let scored = 0;
  try { const matching = require('../matching'); scored = (await matching.scoreEvent(admin, event, added)).length; } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') errors.push(`scoring: ${e.message}`); }
  await outlog.log(admin, { userId: job.user_id, orgId: job.org_id, eventId: event.id, type: 'researched', modelVersion: `research-v1:${mode()}`, payload: { added: added.length, mode: mode(), errors } });
  const short = take < Math.min(count, pool.length);
  return { mode: mode(), added: added.length, scored, considered: pool.length, errors, credits_used: take, out_of_credits: short, message: short ? 'You ran out of research credits; upgrade or top up to add more.' : (added.length ? null : 'No new sponsors found. Try changing the brief or the hint.') };
}

module.exports = { runJob, status, mode, gather, allowed, preRank, keyOf, cityKey, upsertCompany };
