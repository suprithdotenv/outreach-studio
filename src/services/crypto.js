// AES-256-GCM for secrets stored in the database (Gmail refresh tokens). Key: TOKEN_ENC_KEY (any string of 32+ characters).
const crypto = require('crypto');
const config = require('../config');

const keyBytes = () => {
  const k = process.env.TOKEN_ENC_KEY || (config.devMode ? 'dev-only-token-encryption-key-0123456789' : '');
  if (!k || k.length < 32) throw new Error('TOKEN_ENC_KEY (32+ characters) is required to store email credentials');
  return crypto.createHash('sha256').update(k).digest();
};
const configured = () => { try { keyBytes(); return true; } catch (e) { return false; } };
function encrypt(plain) {
  const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', keyBytes(), iv);
  const enc = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join('.');
}
function decrypt(blob) {
  const [v, iv, tag, enc] = String(blob).split('.'); if (v !== 'v1') throw new Error('Unknown token format');
  const d = crypto.createDecipheriv('aes-256-gcm', keyBytes(), Buffer.from(iv, 'base64')); d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(enc, 'base64')), d.final()]).toString('utf8');
}
// Signed, expiring state for OAuth round trips (binds the callback to the user who started it).
function signState(payload, ttlMs = 10 * 60 * 1000) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + ttlMs })).toString('base64url');
  return `${body}.${crypto.createHmac('sha256', keyBytes()).update(body).digest('base64url')}`;
}
function verifyState(state) {
  const [body, sig] = String(state || '').split('.'); if (!body || !sig) return null;
  const want = crypto.createHmac('sha256', keyBytes()).update(body).digest('base64url');
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  try { const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); return p.exp > Date.now() ? p : null; } catch (e) { return null; }
}
module.exports = { encrypt, decrypt, signState, verifyState, configured };
