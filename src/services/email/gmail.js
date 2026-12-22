// Gmail sending via OAuth (scope gmail.send + userinfo.email only: the app can send, never read mail).
// GMAIL_MOCK=1 swaps the Google endpoints for a local fake so the whole flow can be exercised without credentials.
const config = require('../../config');
const crypto = require('crypto');

const SCOPES = ['https://www.googleapis.com/auth/gmail.send', 'https://www.googleapis.com/auth/userinfo.email'];
const mock = () => process.env.GMAIL_MOCK === '1' && !config.isProduction;
const clientId = () => process.env.GOOGLE_CLIENT_ID || ''; const clientSecret = () => process.env.GOOGLE_CLIENT_SECRET || '';
const redirectUri = () => process.env.GOOGLE_REDIRECT_URI || `${config.appUrl}/api/email/gmail/callback`;
const configured = () => mock() || !!(clientId() && clientSecret());

function authUrl(state) {
  if (mock()) return `${redirectUri()}?code=mock-code&state=${encodeURIComponent(state)}`;
  const q = new URLSearchParams({ client_id: clientId(), redirect_uri: redirectUri(), response_type: 'code', scope: SCOPES.join(' '), access_type: 'offline', prompt: 'consent', state });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}
async function post(url, body, fetchImpl) {
  const r = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body), signal: AbortSignal.timeout(10000) });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`Google: ${j.error_description || j.error || r.status}`); return j;
}
// -> { refresh_token, address }
async function exchangeCode(code, { fetchImpl = fetch } = {}) {
  if (mock()) return { refresh_token: 'mock-refresh-token', address: 'organiser@gmail.mock' };
  const t = await post('https://oauth2.googleapis.com/token', { code, client_id: clientId(), client_secret: clientSecret(), redirect_uri: redirectUri(), grant_type: 'authorization_code' }, fetchImpl);
  if (!t.refresh_token) throw new Error('Google did not return a refresh token; remove the app from your Google account permissions and connect again');
  const u = await (await fetchImpl('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${t.access_token}` } })).json();
  if (!u.email) throw new Error('Could not read the Gmail address'); return { refresh_token: t.refresh_token, address: u.email };
}
async function accessToken(refresh, { fetchImpl = fetch } = {}) {
  if (mock()) return 'mock-access-token';
  return (await post('https://oauth2.googleapis.com/token', { refresh_token: refresh, client_id: clientId(), client_secret: clientSecret(), grant_type: 'refresh_token' }, fetchImpl)).access_token;
}
const hdr = (v) => String(v).replace(/[\r\n]+/g, ' ');
const b64 = (buf) => Buffer.from(buf).toString('base64').replace(/(.{76})/g, '$1\r\n');
// RFC 2822 message: text/plain, plus attachments as multipart/mixed.
function mime({ from, to, replyTo, subject, text, headers = {}, attachments = [] }) {
  const lines = [`From: ${hdr(from)}`, `To: ${hdr(to)}`, ...(replyTo ? [`Reply-To: ${hdr(replyTo)}`] : []), `Subject: =?UTF-8?B?${Buffer.from(subject, 'utf8').toString('base64')}?=`, 'MIME-Version: 1.0',
    ...Object.entries(headers).map(([k, v]) => `${hdr(k)}: ${hdr(v)}`)];
  const textPart = ['Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', b64(Buffer.from(text, 'utf8'))].join('\r\n');
  if (!attachments.length) return [...lines, textPart].join('\r\n');
  const bd = 'rw_' + crypto.randomBytes(12).toString('hex');
  const parts = [`--${bd}`, textPart, ...attachments.flatMap((a) => [`--${bd}`, `Content-Type: ${a.mime || 'application/pdf'}; name="${hdr(a.filename)}"`, 'Content-Transfer-Encoding: base64', `Content-Disposition: attachment; filename="${hdr(a.filename)}"`, '', b64(a.content)]), `--${bd}--`];
  return [...lines, `Content-Type: multipart/mixed; boundary="${bd}"`, '', parts.join('\r\n')].join('\r\n');
}
async function send(msg, { refreshToken, fetchImpl = fetch }) {
  if (mock()) { (module.exports.outbox = module.exports.outbox || []).push(msg); return { mode: 'gmail', id: 'mock-' + crypto.randomBytes(6).toString('hex') }; }
  const token = await accessToken(refreshToken, { fetchImpl });
  const raw = Buffer.from(mime(msg), 'utf8').toString('base64url');
  const r = await fetchImpl('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ raw }), signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.id) throw new Error(`Gmail rejected the email: ${String((j.error && j.error.message) || r.status).slice(0, 200)}`);
  return { mode: 'gmail', id: j.id };
}
async function revoke(refresh, { fetchImpl = fetch } = {}) { if (mock()) return; try { await post('https://oauth2.googleapis.com/revoke', { token: refresh }, fetchImpl); } catch (e) { /* best effort */ } }
module.exports = { configured, mock, authUrl, exchangeCode, accessToken, send, mime, revoke, SCOPES, redirectUri, outbox: [] };
