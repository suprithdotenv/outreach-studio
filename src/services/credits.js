// Research credits: one credit per prospect researched. Allowance resets monthly to the plan's amount (never below what was topped up).
const { limitsFor } = require('./plans');
const { must } = require('../http');

const MONTH = 30 * 24 * 3600 * 1000;

// admin = service-role db. Returns the org row after any monthly reset.
async function ensurePeriod(admin, orgId, now = new Date()) {
  const org = must(await admin.from('organisations').select('*').eq('id', orgId).single());
  if (now - new Date(org.credits_period_start) >= MONTH) {
    const allowance = limitsFor(org.plan).credits;
    const credits = Math.max(org.credits, allowance);
    must(await admin.from('organisations').update({ credits, credits_period_start: now.toISOString() }).eq('id', orgId));
    must(await admin.from('credit_ledger').insert({ org_id: orgId, delta: credits - org.credits, reason: 'monthly_reset' }));
    return { ...org, credits, credits_period_start: now.toISOString() };
  }
  return org;
}

// Takes up to `n` credits; returns how many were taken (0..n).
async function consume(admin, orgId, n, reason, ref) {
  const org = await ensurePeriod(admin, orgId);
  const take = Math.max(0, Math.min(n, org.credits));
  if (take > 0) {
    must(await admin.from('organisations').update({ credits: org.credits - take }).eq('id', orgId));
    must(await admin.from('credit_ledger').insert({ org_id: orgId, delta: -take, reason, ref: ref || null }));
  }
  return take;
}
async function grant(admin, orgId, n, reason, ref) {
  const org = must(await admin.from('organisations').select('credits').eq('id', orgId).single());
  must(await admin.from('organisations').update({ credits: org.credits + n }).eq('id', orgId));
  must(await admin.from('credit_ledger').insert({ org_id: orgId, delta: n, reason, ref: ref || null }));
}
module.exports = { ensurePeriod, consume, grant };
