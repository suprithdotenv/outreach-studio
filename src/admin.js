// Service-role database access. TRUST BOUNDARY: this is the ONLY module that reads
// SUPABASE_SERVICE_ROLE_KEY, and it may only be imported by the cron route, the public
// unsubscribe/marketplace/report pages, the webhooks (Resend, Razorpay), the research worker, org invites, billing and document storage. Callers must scope every write by
// user_id/row id themselves (RLS does not apply to this client).
const { createClient } = require('@supabase/supabase-js');
const config = require('./config');

let client = null;
let clientKey = '';

// Returns a query-builder-compatible client, or null when not configured.
function adminDb() {
  if (config.devMode) return require('./middleware/auth').getMemDb().admin();
  if (!config.supabaseUrl || !config.serviceRoleKey) return null;
  const key = `${config.supabaseUrl}|${config.serviceRoleKey}`;
  if (!client || clientKey !== key) {
    client = createClient(config.supabaseUrl, config.serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
    clientKey = key;
  }
  return client;
}

module.exports = { adminDb };
