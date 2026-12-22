// Razorpay (TEST mode only). Orders are created server-side; the browser opens Razorpay Checkout; the payment is confirmed by
// signature check (browser callback) and by webhook. Live keys are refused on purpose until the app is reviewed for production.
const crypto = require('crypto');
const config = require('../config');

const keyId = () => process.env.RAZORPAY_KEY_ID || ''; const keySecret = () => process.env.RAZORPAY_KEY_SECRET || '';
const mock = () => process.env.RAZORPAY_MOCK === '1' && !config.isProduction;
const isTestKey = () => /^rzp_test_/.test(keyId());
const configured = () => mock() || (isTestKey() && !!keySecret());
const status = () => (mock() ? { ok: true, mode: 'mock' } : !keyId() || !keySecret() ? { ok: false, reason: 'RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET are not set' } : !isTestKey() ? { ok: false, reason: 'Only Razorpay test keys (rzp_test_...) are accepted for now' } : { ok: true, mode: 'test' });

const eq = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const hmac = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');
const MOCK_SECRET = 'mock-razorpay-secret';

async function createOrder({ amountPaise, receipt, notes = {}, fetchImpl = fetch }) {
  if (mock()) return { id: 'order_mock_' + crypto.randomBytes(6).toString('hex'), amount: amountPaise, currency: 'INR' };
  const r = await fetchImpl('https://api.razorpay.com/v1/orders', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from(`${keyId()}:${keySecret()}`).toString('base64') }, body: JSON.stringify({ amount: amountPaise, currency: 'INR', receipt: String(receipt).slice(0, 40), notes }), signal: AbortSignal.timeout(10000) });
  const j = await r.json().catch(() => ({})); if (!r.ok || !j.id) throw new Error(`Razorpay: ${(j.error && j.error.description) || r.status}`);
  return j;
}
// Browser callback: signature = HMAC_SHA256(order_id + "|" + payment_id, key_secret)
const verifyPayment = (orderId, paymentId, signature) => !!signature && eq(hmac(mock() ? MOCK_SECRET : keySecret(), `${orderId}|${paymentId}`), signature);
const mockSign = (orderId, paymentId) => hmac(MOCK_SECRET, `${orderId}|${paymentId}`);
// Webhook: signature = HMAC_SHA256(raw body, webhook secret)
const verifyWebhook = (rawBody, signature) => { const s = process.env.RAZORPAY_WEBHOOK_SECRET || (mock() ? MOCK_SECRET : ''); return !!s && !!signature && !!rawBody && eq(hmac(s, rawBody), signature); };
module.exports = { configured, status, mock, keyId, createOrder, verifyPayment, verifyWebhook, mockSign, MOCK_SECRET };
