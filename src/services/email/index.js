// Pluggable email provider per user: Gmail (only if the user chose to connect it) > the bot sender (Resend on the
// platform domain, the default; see identity.js) > mailto/copy fallback when no Resend key is set.
const config = require('../../config');
const resend = require('./resend');
const mailto = require('./mailto');
const gmail = require('./gmail');
const crypto = require('../crypto');
const { must } = require('../../http');

const providerName = () => (config.resendKey ? 'resend' : 'mailto'); // server-wide default (no user context)

// Which provider will this user's mail go through? Returns { name, account? }. `db` may be a user or service-role client.
async function resolve(db, userId) {
  if (gmail.configured() && crypto.configured()) {
    const a = must(await db.from('email_accounts').select('*').eq('user_id', userId).eq('provider', 'gmail').eq('status', 'active').maybeSingle());
    if (a && a.token_enc) return { name: 'gmail', account: a };
  }
  return { name: providerName() };
}

// msg: { from, to, replyTo, subject, text, headers, attachments:[{filename, content:Buffer, mime}] }
async function send(msg, prov = { name: providerName() }) {
  if (prov.name === 'gmail') return gmail.send(msg, { refreshToken: crypto.decrypt(prov.account.token_enc) });
  if (prov.name === 'resend') return resend.send(msg);
  return mailto.build(msg);
}

module.exports = { send, providerName, resolve };
