// Evidence verification. The model is never trusted about what a page says: the server fetches the cited page itself and
// checks that the quoted text (or email address) is literally there. URLs come from the web, so fetching is SSRF-safe:
// https only, the address actually connected to must be public (checked at connect time, so DNS rebinding cannot swap it),
// redirects re-checked, size and time capped.
const https = require('https');
const dns = require('dns');
const net = require('net');
const zlib = require('zlib');
const { pipeline } = require('stream');

const MAX_BYTES = 1_000_000;
const TIMEOUT_MS = 8000;

const blocked = new net.BlockList();
[['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]].forEach(([a, p]) => blocked.addSubnet(a, p, 'ipv4'));
// IPv6: only global unicast (2000::/3) is allowed, minus the ranges that tunnel to IPv4 or are documentation-only.
const global6 = new net.BlockList(); global6.addSubnet('2000::', 3, 'ipv6');
[['2001::', 32], ['2001:db8::', 32], ['2002::', 16]].forEach(([a, p]) => blocked.addSubnet(a, p, 'ipv6'));

function isPublicIp(ip) {
  const fam = net.isIP(ip);
  if (fam === 4) return !blocked.check(ip, 'ipv4');
  if (fam === 6) return global6.check(ip, 'ipv6') && !blocked.check(ip, 'ipv6');
  return false;
}

function publicLookup(hostname, options, cb) {
  dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return cb(err);
    if (!addrs.length || addrs.some((a) => !isPublicIp(a.address))) return cb(Object.assign(new Error('Address is not public'), { code: 'EPRIVATE' }));
    return options.all ? cb(null, addrs) : cb(null, addrs[0].address, addrs[0].family);
  });
}

function parseUrl(url) {
  let u; try { u = new URL(String(url)); } catch (e) { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return null;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && !isPublicIp(host)) return null;
  return u;
}

function get(u, signal) {
  return new Promise((resolve, reject) => {
    const req = https.get(u, { lookup: publicLookup, signal, headers: { 'User-Agent': 'ReachwiseBot/1.0 (evidence check)', Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5', 'Accept-Encoding': 'gzip, br, identity' } }, resolve);
    req.on('error', reject);
  });
}

// The signal covers the whole body, and pipeline() forwards a dropped or corrupt stream as an error instead of hanging.
async function readBody(res, signal) {
  const enc = res.headers['content-encoding'];
  const unzip = enc === 'gzip' ? zlib.createGunzip() : enc === 'br' ? zlib.createBrotliDecompress() : null;
  const stream = unzip ? pipeline(res, unzip, () => {}) : res;
  const abort = () => { const e = new Error('timed out'); res.destroy(e); stream.destroy(e); };
  if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
  const chunks = []; let size = 0;
  try {
    for await (const c of stream) { chunks.push(c); size += c.length; if (size >= MAX_BYTES) break; }
  } finally { signal.removeEventListener('abort', abort); res.destroy(); }
  return Buffer.concat(chunks).toString('utf8').slice(0, MAX_BYTES);
}

// Returns { ok, status, url, html } and never throws.
async function fetchPage(url, { signal } = {}) {
  let u = parseUrl(url);
  const limit = AbortSignal.timeout(TIMEOUT_MS);
  const sig = signal ? AbortSignal.any([signal, limit]) : limit;
  try {
    for (let hop = 0; u && hop < 4; hop++) {
      const res = await get(u, sig);
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.resume(); u = parseUrl(new URL(res.headers.location, u).href); continue; }
      if (res.statusCode !== 200) { res.resume(); return { ok: false, status: res.statusCode, url: u.href }; }
      if (!/text\/|html|xml/i.test(res.headers['content-type'] || '')) { res.resume(); return { ok: false, status: 200, url: u.href, reason: 'not a text page' }; }
      return { ok: true, status: 200, url: u.href, html: await readBody(res, sig) };
    }
    return { ok: false, reason: u ? 'too many redirects' : 'address not allowed' };
  } catch (e) { return { ok: false, reason: e.code === 'EPRIVATE' ? 'address not allowed' : 'unreachable' }; }
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"' };
const decode = (s) => s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
  if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
  const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
});

// A single forward pass over the markup: hostile pages (thousands of unclosed "<!--" or "<script") cost linear time.
function scan(html) {
  const s = String(html).slice(0, MAX_BYTES); const lower = s.replace(/[A-Z]/g, (c) => c.toLowerCase()); // ASCII only: same length as the source
  const text = []; const links = [];
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt < 0) { text.push(s.slice(i)); break; }
    text.push(s.slice(i, lt), ' ');
    if (s.startsWith('<!--', lt)) { const end = s.indexOf('-->', lt + 4); if (end < 0) break; i = end + 3; continue; }
    if (!/[a-z\/!]/.test(lower[lt + 1] || '')) { text.push('<'); i = lt + 1; continue; }
    let j = lt + 1; let quote = '';
    for (; j < s.length; j++) {
      const c = s[j];
      if (quote) { if (c === quote) quote = ''; } else if ((c === '"' || c === "'") && s[j - 1] === '=') quote = c; else if (c === '>') break;
    }
    const tag = s.slice(lt, j + 1);
    const href = /\shref=(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    if (href) links.push(decode(href[1] ?? href[2] ?? href[3]));
    i = j + 1;
    const raw = /^<(script|style|noscript|template)(?=[\s\/>])/i.exec(tag);
    if (raw) { const close = lower.indexOf(`</${raw[1].toLowerCase()}`, i); if (close < 0) break; i = close; }
  }
  return { text: text.join(''), links };
}

// Visible text plus mailto: and tel: targets (a published address or number is often only in the link).
function pageText(html) {
  const { text, links } = scan(html);
  const contacts = links.filter((l) => /^(mailto|tel):/i.test(l)).map((l) => l.replace(/^(mailto|tel):/i, '').split('?')[0]);
  return decode(`${text} ${contacts.join(' ; ')}`);
}
function pageLinks(html, base) {
  return scan(html).links.map((l) => { try { return new URL(l, base).href; } catch (e) { return null; } }).filter((l) => l && l.startsWith('https:'));
}

const normalize = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2010-\u2015]/g, '-').replace(/[^\p{L}\p{N}@.+_'-]+/gu, ' ').replace(/\.(?![\p{L}\p{N}])/gu, ' ').replace(/\s+/g, ' ').trim();

// A quote counts only if it is substantial and appears as a whole phrase. Short fragments would match by accident.
function containsQuote(text, quote) {
  const q = normalize(quote).replace(/^[.'"-]+|[.'"-]+$/g, '');
  if (q.length < 20 || q.split(' ').length < 4) return false;
  return normalize(text).includes(q);
}
function containsEmail(text, email) {
  const e = String(email || '').toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return false;
  return normalize(text).split(' ').some((w) => w.includes('@') && w.length < 200 && w.replace(/^[.'_-]+|[.'_-]+$/g, '') === e);
}
function containsPhone(text, phone) {
  let want = String(phone || '').replace(/\D/g, '');
  if (want.length > 10) want = want.slice(-10);
  want = want.replace(/^0+/, '');
  if (want.length < 7) return false;
  const runs = String(text).replace(/(\d)[\s().\u2010-\u2015-]{1,3}(?=\d)/g, '$1').match(/\d+/g) || [];
  return runs.some((r) => r.endsWith(want) && r.length - want.length <= 3);
}

module.exports = { readBody, fetchPage, pageText, pageLinks, containsQuote, containsEmail, containsPhone, isPublicIp, parseUrl, normalize };
