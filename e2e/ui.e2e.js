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
      LLM_PROVIDER: '', DISCOVERY_STUB: '1', RATE_LIMIT_MAX: '100000' }, stdio: ['ignore', 'pipe', 'pipe'] });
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
    page.on('console', (m) => { if (m.type() === 'error' && !/favicon/.test(m.text())) errors.push('console: ' + m.text().slice(0, 200)); });
    const view = async () => (await page.locator('#view').innerText()).replace(/\s+/g, ' ');

    // 1. Every page renders without an error state.
    for (const r of ['dashboard', 'discover', 'leads', 'pipeline', 'campaigns', 'queue', 'inbox', 'analytics', 'settings']) {
      await page.goto(`${BASE}/app/#/${r}`); await page.waitForTimeout(700);
      await page.waitForFunction(() => !document.querySelector('#view .skel'), null, { timeout: 8000 }).catch(() => {});
      const t = await view(); assert.ok(!/Something went wrong/i.test(t), `page ${r} shows an error: ${t.slice(0, 160)}`);
      assert.ok(t.length > 30, `page ${r} is empty`);
    }
    ok('all 9 pages render without an error state');

    // 2. Find people -> results with evidence.
    await page.goto(`${BASE}/app/#/discover`); await page.waitForSelector('#df-desc');
    await page.fill('#df-desc', 'Founders of early-stage AI startups in India building developer tools');
    await page.fill('#df-offer', 'I am a developer who wants to learn from founders');
    await page.fill('#df-name', 'E2E AI founders');
    await page.click('#df-go');
    await page.waitForSelector('input[data-pick]', { timeout: 20000 });
    assert.equal(await page.locator('input[data-pick]').count(), 3);
    assert.ok((await view()).includes('Source page')); ok('Find people returns candidates with source pages');
    assert.ok((await view()).includes('No LinkedIn URL found')); ok('candidate without a LinkedIn URL is labeled, not guessed');

    // 3. Add all with drafts.
    await page.fill('#dr-ctx', 'I admire their work and would like to connect');
    await page.click('#add-go');
    await page.waitForURL(/#\/queue/, { timeout: 15000 }); await page.waitForTimeout(1200);
    const leads = (await api('GET', '/leads')).body; assert.equal(leads.length, 3);
    assert.ok(leads.every((l) => l.source === 'web_search' && /^https:\/\/example\.com\/stub\//.test(l.evidence_url)));
    const camps = (await api('GET', '/campaigns')).body; assert.equal(camps.length, 1); assert.equal(camps[0].name, 'E2E AI founders');
    const pending = (await api('GET', '/messages?status=pending')).body; assert.equal(pending.length, 3);
    assert.ok(pending.every((m) => m.channel === 'linkedin' && m.body.length <= 200 && m.validation_result === 'PASS'));
    assert.ok(pending.every((m) => m.provider === 'template')); ok('3 leads added with provenance; 3 safe LinkedIn drafts (labeled template) in the review queue');

    // 4. Review queue: approve one in the UI.
    assert.ok((await view()).includes('Test Founder'));
    await page.click('[data-act="approve"]'); await page.waitForTimeout(1200);
    assert.equal((await api('GET', '/messages?status=approved')).body.length, 1); ok('approving in the UI moves the message to approved (nothing sent)');

    // 5. LinkedIn messages are copy-only: the removed send endpoint must not exist.
    const approved = (await api('GET', '/messages?status=approved')).body[0];
    assert.equal((await api('POST', `/messages/${approved.id}/send-linkedin`)).status, 404); ok('no LinkedIn auto-send endpoint exists');

    // 6. Manual add lead with a draft, through the form.
    await page.goto(`${BASE}/app/#/leads`); await page.waitForSelector('[data-act="new"]');
    await page.click('[data-act="new"]'); await page.waitForSelector('#lf-name');
    await page.fill('#lf-name', 'Manual Person'); await page.fill('#lf-linkedin_url', 'https://www.linkedin.com/in/manual-person/');
    await page.fill('#lf-ctx', 'Thank them for a great session'); await page.click('#lf-save'); await page.waitForTimeout(1500);
    const lm = (await api('GET', '/leads')).body.find((l) => l.name === 'Manual Person'); assert.ok(lm);
    const md = (await api('GET', '/messages?status=pending')).body.find((m) => m.lead_id === lm.id); assert.ok(md && md.body.length <= 200);
    ok('manual lead form creates the lead and its draft');

    // 7. Dashboard counts reflect reality.
    await page.goto(`${BASE}/app/#/dashboard`); await page.waitForTimeout(1200);
    const d = (await api('GET', '/dashboard')).body; assert.equal(d.leads, 4); assert.ok(!/Something went wrong/.test(await view())); ok(`dashboard stats come from data (${d.leads} leads, ${d.messages_generated} messages)`);

    assert.deepEqual(errors, [], 'browser console/page errors:\n' + errors.join('\n')); ok('no browser console or page errors during the whole run');
    console.log(`\nE2E PASSED (${step} checks)`);
    await browser.close(); stop(); process.exit(0);
  } catch (e) {
    console.error('\nE2E FAILED:', e.message); console.error('--- server log ---\n' + log.slice(-1500));
    try { await browser.close(); } catch { /* */ } stop(); process.exit(1);
  }
})();
