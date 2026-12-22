const path = require('path');
const express = require('express');
const config = require('./config');
const llm = require('./services/llm');
const { HttpError } = require('./http');
const rateLimit = require('express-rate-limit');
const { auth } = require('./middleware/auth');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // behind Vercel's proxy; needed for correct client IPs in rate limiting
// rawBody is kept for webhook signature verification.
const jsonOpts = (limit) => ({ limit, verify: (req, res, buf) => { req.rawBody = buf; } });
const jsonSmall = express.json(jsonOpts('1mb'));
// CSV imports are sent as a JSON string; quotes/newlines double in size when escaped, so give those routes headroom
// (the wizard caps files at ~900 KB; Vercel's own request limit is 4.5 MB).
const jsonImport = express.json(jsonOpts('3mb'));
app.use((req, res, next) => (/^\/api\/leads\/import(\/|$)/.test(req.path) ? jsonImport : jsonSmall)(req, res, next));
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('X-Frame-Options', 'DENY');
  res.set('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  res.set('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
  let supa = '';
  try { if (config.supabaseUrl) supa = ' ' + new URL(config.supabaseUrl).origin; } catch (e) { /* invalid URL: omit */ }
  const voice = config.voiceUrl ? ' ' + config.voiceUrl : '';
  res.set('Content-Security-Policy', [
    "default-src 'self'", "script-src 'self' https://checkout.razorpay.com", "frame-src https://api.razorpay.com", "style-src 'self'", "img-src 'self' data:",
    `connect-src 'self'${supa}${voice}`, "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'", "object-src 'none'",
  ].join('; '));
  next();
});

// Public unsubscribe page (service-role scoped by signed token; see src/routes/public.js).
app.use('/r', (req, res, next) => (config.devMode || config.supabaseConfigured ? next() : res.status(503).type('text').send('Not configured')), require('./routes/reports').pub);
app.use('/b', (req, res, next) => (config.devMode || config.supabaseConfigured ? next() : res.status(503).type('text').send('Not configured')), require('./routes/marketplace').pub);
app.use('/u', (req, res, next) => (config.devMode || config.supabaseConfigured ? next() : res.status(503).type('text').send('Not configured')), require('./routes/public'));

const api = express.Router();
api.get('/health', (req, res) => res.json({ ok: true }));
// Public values only (anon key is designed to be public). The service-role key is never exposed here.
api.get('/config', (req, res) => res.json({
  supabaseUrl: config.supabaseUrl,
  supabaseAnonKey: config.supabaseAnonKey,
  devMode: config.devMode,
  voiceUrl: config.voiceUrl,
  llmProvider: llm.providerName(),
}));
// Without Supabase config (and without explicit DEV_MODE=1 outside production) the API is unusable.
api.use((req, res, next) => {
  if (config.devMode || config.supabaseConfigured) return next();
  res.status(503).json({ error: 'Server is not configured: set SUPABASE_URL and SUPABASE_ANON_KEY (or DEV_MODE=1 for local development only).' });
});
// Secret/signature-authenticated routes (use the service-role client). Everything below requires a user JWT.
api.use('/email', require('./routes/gmail').pub);
api.use('/cron', require('./routes/cron'));
api.use('/webhooks', require('./routes/webhooks'));
api.use('/webhooks', require('./routes/billing').hook);
api.use(auth);
// Per-user (falls back to IP) limits on expensive routes. Runs after auth so req.user is set.
const limiter = rateLimit({
  windowMs: 60 * 1000,
  limit: parseInt(process.env.RATE_LIMIT_MAX, 10) || 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => (req.user && req.user.id) || req.ip,
  handler: (req, res) => res.status(429).json({ error: 'Too many requests; slow down and try again shortly.' }),
});
api.post(['/messages/generate', '/messages/:id/regenerate', '/messages/:id/validate', '/messages/:id/send', '/messages/approve-bulk',
  '/leads/import', '/leads/import/preview', '/leads/bulk', '/campaigns/:id/generate', '/discover/parse', '/discover/search', '/discover/accept',
  '/events/:id/discover', '/events/:id/turn', '/events/:id/import', '/events/:id/prospects/:leadId/pitch', '/events/:id/pitch-bulk', '/events/:id/deals/:leadId/suggest-reply',
  '/events/:id/prospects/:leadId/verify', '/events/:id/prospects/:leadId/find-route', '/events/:id/documents', '/marketplace/events/:id/propose', '/billing/checkout'], limiter);
api.post('/brain/conversations/:id/turn', limiter);
api.use('/brain', require('./routes/brain'));
api.use('/email', require('./routes/gmail').authed);
api.use('/marketplace', require('./routes/marketplace').authed);
api.use('/billing', require('./routes/billing').router);
api.use('/admin', require('./routes/admin').router);
api.use('/orgs', require('./routes/orgs'));
api.use('/events', require('./routes/events'));
api.use('/events', require('./routes/pitch'));
api.use('/events', require('./routes/deals'));
api.use('/events', require('./routes/memory'));
api.use('/events', require('./routes/reports').router);
api.use(require('./routes/documents'));
api.use('/research', require('./routes/research'));
api.use('/dashboard', require('./routes/dashboard'));
api.use('/leads', require('./routes/leads'));
api.use('/discover', require('./routes/discover'));
api.use('/campaigns', require('./routes/sequences'));
api.use('/campaigns', require('./routes/campaigns'));
api.use('/enrollments', require('./routes/enrollments'));
api.use('/analytics', require('./routes/analytics'));
api.use('/messages', require('./routes/send'));
api.use('/messages', require('./routes/messages'));
api.use(require('./routes/queue'));
api.use(require('./routes/settings'));
api.use('/followups', require('./routes/followups'));
api.use((req, res) => res.status(404).json({ error: 'Not found' }));
app.use('/api', api);

app.use(express.static(path.join(__dirname, '..', 'public')));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, details: err.details });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request body too large' });
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

if (require.main === module) {
  // dev mode has no real login, so it is reachable from this computer only
  app.listen(config.port, config.devMode ? '127.0.0.1' : undefined, () => {
    console.log(`Listening on http://localhost:${config.port}`);
    if (config.devMode) require('./services/research/worker').startInProcess(); // in-memory data cannot be shared with a separate worker
    const brainTasks = require('./brain/tasks');
    if (brainTasks.shouldRunInline()) brainTasks.start(); // picks up queued and interrupted research
    if (config.devMode && process.env.SEED_DEMO !== '0') require('./devSeed').seed(`http://127.0.0.1:${config.port}`).then((r) => console.log(`Demo data ready: ${r.events} Bangalore events (club, fest, NGO, agency) plus open-to-sponsor businesses. All fictional.`), (e) => console.warn('Demo seed failed:', e.message));
    if (config.devMode) console.warn('DEV MODE (DEV_MODE=1): using in-memory data and NO real authentication.');
    else if (!config.supabaseConfigured) console.warn('Supabase not configured: /api returns 503. Set SUPABASE_URL and SUPABASE_ANON_KEY, or DEV_MODE=1 for local dev.');
    if (!llm.isAvailable()) console.warn('No ANTHROPIC_API_KEY or GROQ_API_KEY: messages use the labeled template fallback (not AI).');
  });
}

module.exports = app;
