// Signed unsubscribe tokens: base64url("userId.leadId") + "." + HMAC-SHA256. No expiry (links in old emails must keep working).
const crypto = require('crypto');
const config = require('../config');
const { isUuid } = require('../validate');

const mac = (payload) => crypto.createHmac('sha256', config.unsubSecret).update(payload).digest('base64url');
const configured = () => !!config.unsubSecret;

function sign(userId, leadId) {
  if (!configured()) throw new Error('UNSUB_SECRET is not set');
  const payload = Buffer.from(`${userId}.${leadId}`).toString('base64url');
  return `${payload}.${mac(payload)}`;
}

function verify(token) {
  if (!configured() || typeof token !== 'string') return null;
  const [payload, sig, extra] = token.split('.');
  if (!payload || !sig || extra !== undefined) return null;
  const want = Buffer.from(mac(payload));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  const [userId, leadId] = Buffer.from(payload, 'base64url').toString().split('.');
  return isUuid(userId) && isUuid(leadId) ? { userId, leadId } : null;
}

const url = (userId, leadId) => `${config.appUrl}/u/${sign(userId, leadId)}`;

module.exports = { sign, verify, url, configured };
