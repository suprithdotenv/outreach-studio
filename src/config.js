require('dotenv').config();

// Values are read lazily so tests can toggle env vars.
const config = {
  port: parseInt(process.env.PORT, 10) || 3000,
  get supabaseUrl() { return process.env.SUPABASE_URL || ''; },
  get supabaseAnonKey() { return process.env.SUPABASE_ANON_KEY || ''; },
  // Server-only secrets. The service-role key is used ONLY via src/admin.js (cron, unsubscribe, webhook routes).
  get serviceRoleKey() { return process.env.SUPABASE_SERVICE_ROLE_KEY || ''; },
  get resendKey() { return process.env.RESEND_API_KEY || ''; },
  get resendWebhookSecret() { return process.env.RESEND_WEBHOOK_SECRET || ''; },
  get cronSecret() { return process.env.CRON_SECRET || ''; },
  get appUrl() { return (process.env.APP_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '') || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, ''); },
  // HMAC key for unsubscribe tokens. A fixed default exists ONLY in dev mode; everywhere else UNSUB_SECRET is required
  // (without it unsubscribe links cannot be signed, so sending is blocked with code unsub_not_configured).
  get unsubSecret() { return process.env.UNSUB_SECRET || (this.devMode ? 'dev-only-unsub-secret' : ''); },
  get anthropicKey() { return process.env.ANTHROPIC_API_KEY || ''; },
  get groqKey() { return process.env.GROQ_API_KEY || ''; },
  get groqModel() { return process.env.GROQ_MODEL || 'llama-3.3-70b-versatile'; },
  // Bot sender: every Resend email goes out From this platform address (on your verified domain), with the user's
  // name as the display name and their own email as Reply-To. Users never connect an account or provide keys.
  get resendFrom() { return (process.env.RESEND_FROM_EMAIL || '').trim(); },
  get senderBrand() { return (process.env.SENDER_BRAND || 'Reachwise').trim(); },
  // Optional: an address on a Resend inbound domain (e.g. replies@in.example.com). When set, each email's Reply-To also
  // carries replies+<lead id>@... so replies reach the app (stopping follow-ups) as well as the user's inbox.
  get resendInbound() { return (process.env.RESEND_INBOUND_EMAIL || '').trim().toLowerCase(); },
  get dailyEmailLimit() { return parseInt(process.env.DAILY_EMAIL_LIMIT, 10) || 0; },
  anthropicModel: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
  get isProduction() { return process.env.NODE_ENV === 'production' || !!process.env.VERCEL; },
  get supabaseConfigured() { return !!(this.supabaseUrl && this.supabaseAnonKey); },
  // DEV MODE (in-memory data, no real auth) is opt-in via DEV_MODE=1, only without Supabase,
  // and never in production (NODE_ENV=production or running on Vercel).
  // the on-device voice service; only a loopback address is accepted, so audio cannot be pointed elsewhere
  get voiceUrl() { const u = process.env.VOICE_URL || ''; return /^ws:\/\/(127\.0\.0\.1|localhost):\d+$/.test(u) ? u : null; },
  get devMode() { return process.env.DEV_MODE === '1' && !this.isProduction && !this.supabaseConfigured; },
};

module.exports = config;
