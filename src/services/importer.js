// CSV import planning: validate rows, dedupe by lower(email) against existing leads and within the file.
const { fetchAll, chunk, must, HttpError } = require('../http');
const { validateLead } = require('../validate');

const MAX_IMPORT_ROWS = 2000;

// rows: [{line, data}] -> { fresh: [{line, lead}], dupes: [{line, lead, existingId|null, reason}], invalid: [{line, error}] }
async function classify(db, rows) {
  const existing = await fetchAll(() => db.from('leads').select('id,email'));
  const byEmail = new Map(existing.filter((l) => l.email).map((l) => [l.email.toLowerCase(), l.id]));
  const seen = new Set();
  const out = { fresh: [], dupes: [], invalid: [] };
  for (const { line, data } of rows) {
    let lead;
    try { lead = validateLead(data); } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      out.invalid.push({ line, error: e.details ? e.details.join('; ') : e.message });
      continue;
    }
    if (lead.email) {
      if (seen.has(lead.email)) { out.dupes.push({ line, lead, existingId: null, reason: 'duplicate_in_file' }); continue; }
      seen.add(lead.email);
      if (byEmail.has(lead.email)) { out.dupes.push({ line, lead, existingId: byEmail.get(lead.email), reason: 'already_exists' }); continue; }
    }
    out.fresh.push({ line, lead });
  }
  return out;
}

async function run(db, userId, plan, { onDuplicate = 'skip', campaignId = null } = {}) {
  const result = { created: 0, updated: 0, skipped: 0, invalid: plan.invalid };
  for (const part of chunk(plan.fresh, 200)) {
    const rows = part.map(({ lead }) => ({ ...lead, ...(campaignId ? { campaign_id: campaignId } : {}), source: 'csv', user_id: userId }));
    const { error } = await db.from('leads').insert(rows);
    if (!error) { result.created += rows.length; continue; }
    for (let i = 0; i < rows.length; i++) { // isolate the bad row(s)
      const r = await db.from('leads').insert(rows[i]);
      if (r.error) result.invalid.push({ line: part[i].line, error: r.error.code === '23505' ? 'Duplicate record' : 'Could not save row' });
      else result.created++;
    }
  }
  for (const d of plan.dupes) {
    if (onDuplicate === 'update' && d.existingId) {
      const { email, status, ...patch } = d.lead; // never rewrite the dedupe key, and never change status (could lift do_not_contact)
      if (Object.keys(patch).length) must(await db.from('leads').update(patch).eq('id', d.existingId));
      result.updated++;
    } else result.skipped++;
  }
  result.invalid.sort((a, b) => a.line - b.line);
  return result;
}

module.exports = { MAX_IMPORT_ROWS, classify, run };
