require('dotenv').config();

// Values are read lazily so tests can toggle env vars.
const config = {
  port: parseInt(process.env.PORT, 10) || 3000,
  get supabaseUrl() { return process.env.SUPABASE_URL || ''; },
  get supabaseAnonKey() { return process.env.SUPABASE_ANON_KEY || ''; },
  get anthropicKey() { return process.env.ANTHROPIC_API_KEY || ''; },
  anthropicModel: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
  get isProduction() { return process.env.NODE_ENV === 'production' || !!process.env.VERCEL; },
  get supabaseConfigured() { return !!(this.supabaseUrl && this.supabaseAnonKey); },
  // DEV MODE (in-memory data, no real auth) is opt-in via DEV_MODE=1, only without Supabase,
  // and never in production (NODE_ENV=production or running on Vercel).
  get devMode() { return process.env.DEV_MODE === '1' && !this.isProduction && !this.supabaseConfigured; },
};

module.exports = config;
