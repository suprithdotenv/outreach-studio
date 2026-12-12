// Append-only funnel log used for analytics and future model training (table outreach_events). Never throws.
const config = require('../config');

async function log(db, { userId, orgId = null, eventId = null, leadId = null, companyId = null, type, modelVersion = null, payload = {} }) {
  try {
    const { error } = await db.from('outreach_events').insert({ user_id: userId, org_id: orgId, event_id: eventId, lead_id: leadId, company_id: companyId, type, model_version: modelVersion, payload });
    if (error && !config.isProduction) console.warn('outreach_events insert failed:', error.message);
  } catch (e) { /* logging must never break a request */ }
}
module.exports = { log };
