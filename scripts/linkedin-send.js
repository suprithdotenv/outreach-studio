#!/usr/bin/env node
// Semi-automated LinkedIn sender. Runs on YOUR machine in a visible browser window.
//  - You log in to LinkedIn yourself in that window (credentials/cookies are never read, stored or sent by this script;
//    the session lives only in the browser profile folder below).
//  - Sends ONLY Reachwise messages that are approved + safety PASS, channel linkedin, not already sent, lead has a linkedin_url.
//  - Marks a message sent in Reachwise ONLY after LinkedIn shows it in the thread. Anything unexpected -> stops, leaves it pending.
//  - Hard cap per run (MAX), random human-like pauses. No CAPTCHA/verification handling: it stops and you deal with it.
// Automating LinkedIn is against LinkedIn's terms and can get the account restricted. Use sparingly, at your own risk.
// Usage: node scripts/linkedin-send.js [--dry-run]
const path = require('path');
const os = require('os');
const BASE = process.env.BASE || 'http://localhost:3000';
const TOKEN = process.env.REACHWISE_TOKEN || 'dev'; // 'dev' only works against `npm run dev:local`
const MAX = Math.min(parseInt(process.env.LI_MAX, 10) || 5, 10);
const DRY = process.argv.includes('--dry-run');
const ONLY_ID = (process.argv.includes('--id') && process.argv[process.argv.indexOf('--id') + 1]) || null;
const PROFILE_DIR = process.env.LI_PROFILE_DIR || path.join(os.homedir(), '.reachwise-linkedin-profile');
const NOTE_LIMIT = 200; // free accounts: 200 chars, ~5 personalized invites/month (LinkedIn shows the remaining count)
const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pause = (a = 1500, b = 4000) => sleep(a + Math.random() * (b - a));

async function api(method, p, body) {
  const r = await fetch(`${BASE}/api${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${j.error || ''}`);
  return j;
}

function isLinkedInProfile(u) {
  try { const x = new URL(u); return /(^|\.)linkedin\.com$/.test(x.hostname) && x.pathname.startsWith('/in/'); } catch { return false; }
}

async function main() {
  let chromium;
  try { ({ chromium } = require('playwright')); } catch { console.error('Playwright is not installed. Run: npm i --no-save playwright'); process.exit(1); }

  const msgs = await api('GET', '/messages');
  const todo = msgs.filter((m) => m.channel === 'linkedin' && m.approval_status === 'approved' && m.validation_result === 'PASS' && m.lead && isLinkedInProfile(m.lead.linkedin_url) && (!ONLY_ID || m.id === ONLY_ID)).slice(0, MAX);
  if (!todo.length) { console.log('Nothing to send: need an APPROVED, safety-PASS LinkedIn message whose lead has a linkedin.com/in/ URL.'); return; }
  console.log(`${todo.length} message(s) ready:`); todo.forEach((m) => console.log(` - ${m.lead.name}: ${m.lead.linkedin_url}`));
  if (DRY) { console.log('--dry-run: nothing opened or sent.'); return; }

  const ctx = await chromium.launchPersistentContext(PROFILE_DIR, { headless: false, viewport: { width: 1200, height: 850 } });
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto('https://www.linkedin.com/feed/');
  if (/login|authwall|checkpoint/.test(page.url()) || (await page.locator('input[name="session_key"]').count())) {
    console.log('Please log in to LinkedIn in the opened window (waiting up to 5 minutes)...');
    await page.waitForURL(/linkedin\.com\/feed/, { timeout: 300000 });
  }

  for (const m of todo) {
    // Re-fetch right before sending: still approved, unchanged, not sent.
    const cur = await api('GET', `/messages/${m.id}`);
    if (cur.approval_status !== 'approved' || cur.body !== m.body) { console.log(`Skip ${m.lead.name}: message changed or no longer approved.`); continue; }
    console.log(`\n-> ${m.lead.name}`);
    await page.goto(m.lead.linkedin_url, { waitUntil: 'domcontentloaded' });
    await pause();
    if (/checkpoint|authwall|challenge/.test(page.url())) { console.log('LinkedIn is asking for verification. Stopping; complete it yourself.'); break; }

    const text = cur.body;
    const name = m.lead.name;
    const nameRe = esc(name);
    // Make sure we are on the right person's profile (never act on the "people also viewed" sidebar).
    await page.waitForLoadState('load').catch(() => {});
    const title = (await page.title()).replace(/^\(\d+\)\s*/, '').trim(); // LinkedIn titles profiles "<Name> | LinkedIn"
    if (!title.toLowerCase().startsWith(name.toLowerCase())) { console.log(`Page title "${title}" does not match lead "${name}". Stopping.`); break; }
    const top = page.locator('main section').first();
    let sent = false;
    const messageBtn = top.getByRole('button', { name: new RegExp(`^Message( ${nameRe})?$`, 'i') }).first();
    if (await messageBtn.count()) {
      await messageBtn.click(); await pause();
      const box = page.locator('div.msg-form__contenteditable[contenteditable="true"], div[role="textbox"][contenteditable="true"]').last();
      await box.click(); await box.fill(text); await pause(800, 2000);
      await page.getByRole('button', { name: /^Send$/ }).last().click(); await pause(2000, 3500);
      sent = await page.locator('.msg-s-event-listitem__body, .msg-s-event__content').filter({ hasText: text.slice(0, 40) }).count() > 0;
    } else {
      if (text.length > NOTE_LIMIT) { console.log(`Not a connection and the text is ${text.length} chars (note limit ${NOTE_LIMIT}). Shorten it in Reachwise (edit + re-approve) or send manually.`); continue; }
      // Connect is either a top-card button or inside "More"; always matched by THIS lead's name.
      const inviteRe = new RegExp(`^Invite ${nameRe} to connect`, 'i');
      let invite = top.getByRole('button', { name: inviteRe }).first();
      if (!(await invite.count())) {
        await top.getByRole('button', { name: /^More$/ }).first().click(); await pause(800, 1800);
        invite = page.getByRole('menuitem', { name: inviteRe }).first();
        if (!(await invite.count())) { console.log(`No Connect option for ${name} (pending already, or connection not offered). Stopping.`); continue; }
      }
      await invite.click(); await pause(1200, 2500);
      const dlg = page.getByRole('dialog').first();
      await dlg.getByText('Add a note', { exact: true }).first().click(); await pause(800, 1800);
      const field = dlg.locator('textarea, [contenteditable], [role="textbox"]').first();
      await field.click(); await field.fill(text); await pause(800, 2000);
      const counter = (await dlg.innerText()).match(/(\d+)\s*\/\s*(\d+)/);
      if (/no personalized invitations|0 personalized invitations/i.test(await dlg.innerText())) { console.log('No personalized invitations left this month. Stopping.'); break; }
      if (counter && +counter[1] > +counter[2]) { console.log(`Note too long (${counter[1]}/${counter[2]}). Stopping.`); break; }
      await dlg.getByRole('button', { name: /^Send$/ }).click(); await pause(2500, 4000);
      await page.reload({ waitUntil: 'domcontentloaded' }); await pause(2500, 4000);
      sent = (await top.getByRole('button', { name: /Pending/i }).count()) > 0 || (await top.getByText(/^Pending$/).count()) > 0 || (await page.getByRole('menuitem', { name: /Pending|Withdraw/i }).count()) > 0;
      if (!sent) { // Pending can also live under More
        await top.getByRole('button', { name: /^More$/ }).first().click().catch(() => {}); await pause(800, 1500);
        sent = (await page.getByRole('menuitem', { name: /Pending|Withdraw/i }).count()) > 0;
        await page.keyboard.press('Escape').catch(() => {});
      }
    }
    if (!sent) { console.log('Could not confirm LinkedIn accepted it. NOT marking as sent. Check the window.'); break; }
    await api('POST', `/messages/${m.id}/mark-sent`);
    console.log(`Sent and recorded for ${m.lead.name}.`);
    await pause(20000, 45000);
  }
  await ctx.close();
}
main().catch((e) => { console.error(e.message); process.exit(1); });
