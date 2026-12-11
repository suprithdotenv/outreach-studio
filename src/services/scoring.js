// Deterministic keyword-based ICP match score (0-100). Not ML.
const tokens = (s) => String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1);

// Fraction (0..1) of ICP tokens found in the lead text.
function overlap(icpText, leadText) {
  const want = tokens(icpText);
  if (!want.length) return null;
  const have = new Set(tokens(leadText));
  const hit = want.filter((t) => have.has(t)).length;
  return hit / want.length;
}

const WEIGHTS = { job_title: 40, industry: 25, location: 20, company_type: 15 };

function scoreLead(lead, icp) {
  const parts = {
    job_title: [icp.job_title, lead.job_title],
    industry: [icp.industry, lead.industry],
    location: [icp.location, lead.location],
    company_type: [icp.company_type, `${lead.company || ''} ${lead.industry || ''}`],
  };
  let total = 0; let max = 0; const reasons = [];
  for (const [k, [want, have]] of Object.entries(parts)) {
    const f = overlap(want, have);
    if (f === null) continue;
    max += WEIGHTS[k];
    total += WEIGHTS[k] * f;
    reasons.push(`${k}: ${Math.round(f * 100)}% match`);
  }
  const score = max ? Math.round((total / max) * 100) : 0;
  return { score, reasons };
}

// Status suggested by the score; only touches leads that haven't been worked yet.
function statusForScore(current, score) {
  if (!['new', 'qualified', 'unqualified'].includes(current)) return current;
  if (score >= 60) return 'qualified';
  if (score < 30) return 'unqualified';
  return 'new';
}

module.exports = { scoreLead, statusForScore };
