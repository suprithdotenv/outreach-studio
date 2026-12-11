const { createClient } = require('@supabase/supabase-js');
const config = require('./config');

const opts = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };

// Anon client used only to verify tokens.
const anon = () => createClient(config.supabaseUrl, config.supabaseAnonKey, opts);

// Per-request client: anon key + the caller's JWT, so Postgres RLS applies as that user.
function clientForUser(token) {
  return createClient(config.supabaseUrl, config.supabaseAnonKey, {
    ...opts,
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
}

module.exports = { anon, clientForUser };
