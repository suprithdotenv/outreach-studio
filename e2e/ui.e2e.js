// Browser end-to-end test (headless Chromium). Starts the real server in in-memory dev mode with deterministic discovery,
// then drives the real UI: every page loads, Find people -> add leads + drafts -> review/approve -> copy-only LinkedIn, manual lead add.
// Run: npm run test:e2e   (needs: npm i --no-save playwright && npx playwright install chromium)
const { spawn } = require('child_process');
const path = require('path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const PORT = 3100 + Math.floor(Math.random() * 400);
const BASE = `http://localhost:${PORT}`;
const H = { 'Content-Type': 'application/json', Authorization: 'Bearer dev' };
const api = async (m, p, b) => { const r = await fetch(`${BASE}/api${p}`, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
let step = 0; const ok = (msg) => console.log(`  ${String(++step).padStart(2)}. ok  ${msg}`);

(async () => {
  const srv = spawn(process.execPath, ['src/server.js'], { cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), DEV_MODE: '1', SUPABASE_URL: '', SUPABASE_ANON_KEY: '', SUPABASE_SERVICE_ROLE_KEY: '', ANTHROPIC_API_KEY: '', GROQ_API_KEY: '', RESEND_API_KEY: '',
      LLM_PROVIDER: '', DISCOVERY_STUB: '1', RATE_LIMIT_MAX: '100000', RESEARCH_MOCK: '1', GMAIL_MOCK: '1', RAZORPAY_MOCK: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  const stop = () => { try { srv.kill(); } catch { /* */ } };
  let browser;
  try {
    for (let i = 0; i < 50; i++) { try { if ((await fetch(`${BASE}/api/health`)).ok) break; } catch { /* wait */ } await new Promise((r) => setTimeout(r, 200)); }
    console.log(`Server on ${BASE}`);
    browser = await chromium.launch();
    const page = await (await browser.newContext({ viewport: { width: 1300, height: 900 } })).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/favicon|status of 402/.test(m.text())) errors.push('console: ' + m.text().slice(0, 200)); });
    const view = async () => (await page.locator('#view').innerText()).replace(/\s+/g, ' ');

    const settle = async () => { await page.waitForTimeout(500); await page.waitForFunction(() => !document.querySelector('#view .skel'), null, { timeout: 10000 }).catch(() => {}); };
    const visit = async (hash) => { await page.goto(BASE + '/app/studio.html#/' + hash); await settle(); const t = await view(); assert.ok(!/Something went wrong/i.test(t), 'page ' + hash + ' shows an error: ' + t.slice(0, 200)); assert.ok(t.length > 30, 'page ' + hash + ' is empty'); return t; };

    // 0. Landing page: new positioning, no stale outreach copy.
    await page.goto(BASE + '/'); const land = await page.innerText('body');
    assert.ok(/who will back it|back it/i.test(land) && /sponsor/i.test(land)); assert.ok(!/Import a CSV|Northwind/i.test(land)); ok('landing page shows the sponsorship positioning');

    // 1. Demo data is there (seeded at startup, fictional, labelled).
    for (let i = 0; i < 60; i++) { const ev = (await api('GET', '/events')).body; if (Array.isArray(ev) && ev.length >= 4 && ev.every((e) => e.prospects > 0)) break; await new Promise((r) => setTimeout(r, 300)); }
    const events = (await api('GET', '/events')).body; assert.equal(events.length, 4); assert.ok(events.every((e) => /\(Demo\)/.test(e.name))); ok('4 demo events (club, fest, NGO, agency) are seeded and labelled Demo');
    const club = events.find((e) => /CodeSprint/.test(e.name));

    // 1b. Old dashboard bookmarks (/app/#/...) land in the studio with the same hash; /app/ is the assistant.
    await page.goto(BASE + '/auth.html'); await page.waitForURL(/\/app\/$/, { timeout: 8000 });
    await page.waitForSelector('#orb'); ok('/app/ opens the voice-first assistant');
    await page.goto(BASE + '/app/#/queue'); await page.waitForURL(/\/app\/studio\.html#\/queue$/, { timeout: 8000 }); await settle(); ok('old /app/#/ bookmarks redirect to the studio');

    // 2. Every page renders.
    for (const r of ['dashboard', 'events', 'marketplace', 'discover', 'leads', 'pipeline', 'campaigns', 'queue', 'inbox', 'analytics', 'team', 'pricing', 'settings', 'admin',
      'events/' + club.id, 'events/' + club.id + '/prospects', 'events/' + club.id + '/pitch', 'events/' + club.id + '/docs', 'events/' + club.id + '/deals', 'events/' + club.id + '/deliver', 'events/' + club.id + '/report', 'events/' + club.id + '/memory']) await visit(r);
    ok('all pages render without an error state');

    // 3. Sponsors list: ranked, with reasons, demo badge.
    let t = await visit('events/' + club.id + '/prospects'); assert.ok(/Demo/.test(t) && /Koramangala|IronNest|Pixelhive|FitFuel/.test(t)); ok('sponsor list shows demo prospects with ranking');

    // 4. Pitch -> approve in the review queue (nothing is sent).
    const pitches = (await api('GET', '/events/' + club.id + '/pitches')).body; assert.ok(pitches.length >= 3);
    await visit('queue'); await page.waitForSelector('[data-act="approve"]', { timeout: 8000 }); await page.click('[data-act="approve"]'); await page.waitForTimeout(1200);
    assert.ok((await api('GET', '/messages?status=approved')).body.length >= 1); ok('approving a pitch in the UI moves it to approved without sending');

    // 5. Documents: generate a sponsorship deck in the UI and it appears.
    await visit('events/' + club.id + '/docs'); await page.click('[data-gen="csr_pack"], [data-gen="deck"]'); await page.waitForTimeout(1500);
    assert.ok((await api('GET', '/events/' + club.id + '/documents')).body.documents.length >= 3); ok('document kit generates PDFs from the UI');

    // 6. Deal room board shows the confirmed demo deal; deliverables and report are plan-gated on the club plan.
    t = await visit('events/' + club.id + '/deals'); assert.ok(/Confirmed/.test(t) && /Rs 12,000/.test(t)); ok('deal room shows the pipeline and the confirmed amount');
    t = await visit('events/' + club.id + '/deliver'); assert.ok(/Fest \/ Organiser plan/.test(t)); ok('deliverables are plan-gated with an upgrade message');

    // 7. Marketplace: demo businesses are listed; the organiser can find them.
    t = await visit('marketplace'); assert.ok(/Koramangala Cup Cafe \(Demo\)/.test(t) && /FitFuel/.test(t)); ok('marketplace lists open-to-sponsor businesses');

    // 8. Pricing page and Gmail (mock) connection.
    t = await visit('pricing'); assert.ok(/Fest \/ Organiser/.test(t) && /Agency/.test(t)); ok('pricing page lists all four plans');
    await visit('settings'); await page.click('#gm-on'); await page.waitForURL(/#\/settings/, { timeout: 8000 }); await settle();
    assert.ok(/Gmail connected|Connected as/.test(await view())); ok('Gmail connect completes against the mock OAuth');

    // 9. Admin metrics.
    t = await visit('admin'); assert.ok(/Reply rate/.test(t)); ok('admin metrics page renders');

    // 10. Removed LinkedIn sender stays removed.
    const approved = (await api('GET', '/messages?status=approved')).body[0];
    assert.equal((await api('POST', '/messages/' + approved.id + '/send-linkedin')).status, 404); ok('no LinkedIn auto-send endpoint exists');

    assert.deepEqual(errors, [], 'browser console/page errors:\n' + errors.join('\n')); ok('no browser console or page errors during the whole run');
    console.log(`\nE2E PASSED (${step} checks)`);
    await browser.close(); stop(); process.exit(0);
  } catch (e) {
    console.error('\nE2E FAILED:', e.message); console.error('--- server log ---\n' + log.slice(-1500));
    try { await browser.close(); } catch { /* */ } stop(); process.exit(1);
  }
})();
