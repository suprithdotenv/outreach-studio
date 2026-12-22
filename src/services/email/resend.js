// Resend transport (https://resend.com/docs/api-reference/emails/send-email). Never logs the API key.
const config = require('../../config');

async function send({ from, to, replyTo, subject, text, headers, attachments }) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.resendKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: [to], subject, text, headers, ...(replyTo ? { reply_to: replyTo } : {}), ...(attachments && attachments.length ? { attachments: attachments.map((a) => ({ filename: a.filename, content: Buffer.from(a.content).toString('base64') })) } : {}) }),
    signal: AbortSignal.timeout(8000),
  });
  let body = null;
  try { body = await res.json(); } catch (e) { /* non-JSON error body */ }
  if (!res.ok || !body || !body.id) {
    const msg = (body && (body.message || body.error)) || `HTTP ${res.status}`;
    throw new Error(`Resend rejected the email: ${String(msg).slice(0, 200)}`);
  }
  return { mode: 'resend', id: body.id };
}

module.exports = { send };
