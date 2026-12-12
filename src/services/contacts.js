// Contact routes and verification. A "route" is HOW to reach a sponsor: an official form/page/programme, a published email or phone, or a walk-in.
// Rules: official pages and forms first; emails only if published on a page we can cite; never guessed; confidence is stored per route.
const dns = require('dns').promises;
const net = require('net');
const llm = require('./llm');

const EMAIL = /^[^\s@]+@([^\s@]+\.[^\s@]+)$/;
const PRIORITY = { programme: 0, form: 1, page: 2, email: 3, phone: 4, walk_in: 5 };
const sortRoutes = (rs) => [...(rs || [])].sort((a, b) => (PRIORITY[a.type] ?? 9) - (PRIORITY[b.type] ?? 9) || (b.verified ? 1 : 0) - (a.verified ? 1 : 0));

// ---- email verification adapters (interface: verifyEmail(addr) -> {status, confidence, method, detail}) ----
async function mxCheck(addr, resolver = dns.resolveMx.bind(dns)) {
  const m = EMAIL.exec(addr); if (!m) return { status: 'invalid', confidence: 'high', method: 'syntax', detail: 'Not a valid address' };
  try { const mx = await resolver(m[1]); return mx && mx.length ? { status: 'unknown', confidence: 'low', method: 'mx', detail: 'The domain accepts mail, but the mailbox itself was not checked (MX only)' } : { status: 'invalid', confidence: 'high', method: 'mx', detail: 'The domain has no mail server' }; }
  catch (e) { return ['ENOTFOUND', 'ENODATA'].includes(e.code) ? { status: 'invalid', confidence: 'high', method: 'mx', detail: 'The domain has no mail server' } : { status: 'unknown', confidence: 'low', method: 'mx', detail: 'Could not check the domain right now' }; }
}
async function providerCheck(addr, { fetchImpl = fetch, provider = process.env.EMAIL_VERIFY_PROVIDER, key = process.env.EMAIL_VERIFY_KEY } = {}) {
  const q = encodeURIComponent(addr);
  if (provider === 'zerobounce') {
    const r = await fetchImpl(`https://api.zerobounce.net/v2/validate?api_key=${encodeURIComponent(key)}&email=${q}`); if (!r.ok) throw new Error(`ZeroBounce HTTP ${r.status}`);
    const j = await r.json(); const s = j.status;
    return { status: s === 'valid' ? 'valid' : ['invalid', 'spamtrap', 'abuse', 'do_not_mail'].includes(s) ? 'invalid' : 'risky', confidence: 'high', method: 'zerobounce', detail: `ZeroBounce: ${s}` };
  }
  if (provider === 'hunter') {
    const r = await fetchImpl(`https://api.hunter.io/v2/email-verifier?email=${q}&api_key=${encodeURIComponent(key)}`); if (!r.ok) throw new Error(`Hunter HTTP ${r.status}`);
    const j = await r.json(); const s = j.data && j.data.status;
    return { status: s === 'valid' ? 'valid' : s === 'invalid' ? 'invalid' : 'risky', confidence: 'high', method: 'hunter', detail: `Hunter: ${s}` };
  }
  throw new Error('No email verification provider configured');
}
const hasProvider = () => ['zerobounce', 'hunter'].includes(process.env.EMAIL_VERIFY_PROVIDER) && !!process.env.EMAIL_VERIFY_KEY;
let adapter = null; // tests inject a mock
const setAdapter = (a) => { adapter = a; };
async function verifyEmail(addr) {
  if (adapter) return adapter(addr);
  if (hasProvider()) { try { return await providerCheck(addr); } catch (e) { /* fall through to the free check */ } }
  return mxCheck(addr);
}

// ---- page/form reachability, with an SSRF guard (route URLs come from the web, so they are untrusted) ----
const privateIp = (ip) => net.isIP(ip) === 4 ? /^(10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) : /^(::1|fc|fd|fe80)/i.test(ip);
async function urlReachable(url, { lookup = dns.lookup.bind(dns), fetchImpl = fetch } = {}) {
  let u; try { u = new URL(url); } catch (e) { return { ok: false, detail: 'Not a valid URL' }; }
  if (u.protocol !== 'https:') return { ok: false, detail: 'Only https pages are checked' };
  try {
    const addrs = await lookup(u.hostname, { all: true });
    if (!addrs.length || addrs.some((a) => privateIp(a.address))) return { ok: false, detail: 'Address is not public' };
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 6000);
    const r = await fetchImpl(u.href, { method: 'HEAD', redirect: 'manual', signal: ac.signal }); clearTimeout(t);
    return r.status < 400 || (r.status >= 300 && r.status < 400) ? { ok: true, detail: `Page responded (${r.status})` } : { ok: false, detail: `Page returned ${r.status}` };
  } catch (e) { return { ok: false, detail: 'Page could not be reached' }; }
}

// Verifies every route of a prospect. `demo` prospects are never fetched over the network (their pages are fictional).
async function verifyRoutes(routes, { demo = false, now = new Date() } = {}) {
  const out = [];
  for (const r of routes || []) {
    const next = { ...r, checked_at: now.toISOString() };
    if (demo) { out.push({ ...next, verified: false, check: 'Demo data: not checked' }); continue; }
    if (r.type === 'email') {
      const v = await verifyEmail(r.value);
      next.check = v.detail; next.method = v.method;
      if (v.status === 'valid') { next.verified = true; next.confidence = 'high'; }
      else if (v.status === 'invalid') { next.verified = false; next.confidence = 'invalid'; }
      else { next.verified = false; next.confidence = v.method === 'mx' ? 'low' : (r.confidence || 'low'); next.label = (r.label || 'Published email') + (v.method === 'mx' ? ' (MX only: mailbox not checked)' : ''); }
    } else if (['form', 'page', 'programme'].includes(r.type)) {
      const v = await urlReachable(r.value); next.check = v.detail; next.verified = v.ok; if (!v.ok) next.confidence = 'low';
    } else { next.check = 'Cannot be verified automatically'; }
    out.push(next);
  }
  return out;
}

// Looks for more routes for one company via web search (routes only, cited). Not available without a search provider.
const ROUTE_SYSTEM = `Find how to reach the sponsorship / partnerships / marketing / CSR decision maker of one company, using public pages you read.
Prefer an official sponsorship or partnership page or form, then a business email or phone literally published on a page. NEVER guess or construct an email, never personal emails, never LinkedIn.
Reply with ONLY JSON: {"routes":[{"type":"form"|"page"|"email"|"phone"|"programme","value","source_url","label"}]}`;
async function findMoreRoutes(company, city) {
  if (!llm.canSearch()) return { routes: [], note: 'Live search is not configured, so no new routes can be looked up.' };
  const web = require('./research/sources/webSearch');
  const out = await llm.askWithSearch(ROUTE_SYSTEM, JSON.stringify({ company: company.name, website: company.website, city }));
  const clean = web.sanitize({ companies: [{ name: company.name, evidence: [{ kind: 'other', claim: 'route lookup', url: company.website || 'https://example.invalid/' }], routes: out.routes }] }, city);
  return { routes: clean.length ? clean[0].routes : [], note: null };
}

module.exports = { sortRoutes, verifyEmail, mxCheck, providerCheck, urlReachable, verifyRoutes, findMoreRoutes, setAdapter, hasProvider };
