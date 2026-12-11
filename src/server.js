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
app.use(express.json({ limit: '1mb' }));
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('X-Frame-Options', 'DENY');
  res.set('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  let supa = '';
  try { if (config.supabaseUrl) supa = ' ' + new URL(config.supabaseUrl).origin; } catch (e) { /* invalid URL: omit */ }
  res.set('Content-Security-Policy', [
    "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:",
    `connect-src 'self'${supa}`, "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'", "object-src 'none'",
  ].join('; '));
  next();
});

const api = express.Router();
api.get('/health', (req, res) => res.json({ ok: true }));
// Public values only (anon key is designed to be public). Service-role key is never used.
api.get('/config', (req, res) => res.json({
  supabaseUrl: config.supabaseUrl,
  supabaseAnonKey: config.supabaseAnonKey,
  devMode: config.devMode,
  llmProvider: llm.providerName(),
}));
// Without Supabase config (and without explicit DEV_MODE=1 outside production) the API is unusable.
api.use((req, res, next) => {
  if (config.devMode || config.supabaseConfigured) return next();
  res.status(503).json({ error: 'Server is not configured: set SUPABASE_URL and SUPABASE_ANON_KEY (or DEV_MODE=1 for local development only).' });
});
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
api.post(['/messages/generate', '/messages/:id/regenerate', '/messages/:id/validate', '/leads/import'], limiter);
api.use('/dashboard', require('./routes/dashboard'));
api.use('/leads', require('./routes/leads'));
api.use('/campaigns', require('./routes/campaigns'));
api.use('/messages', require('./routes/messages'));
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
  app.listen(config.port, () => {
    console.log(`Listening on http://localhost:${config.port}`);
    if (config.devMode) console.warn('DEV MODE (DEV_MODE=1): using in-memory data and NO real authentication.');
    else if (!config.supabaseConfigured) console.warn('Supabase not configured: /api returns 503. Set SUPABASE_URL and SUPABASE_ANON_KEY, or DEV_MODE=1 for local dev.');
    if (!llm.isAvailable()) console.warn('No ANTHROPIC_API_KEY: messages use the labeled template fallback (not AI).');
  });
}

module.exports = app;
