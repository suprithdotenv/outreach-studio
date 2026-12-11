// Pluggable email provider: Resend when RESEND_API_KEY is set, otherwise the mailto/copy fallback.
const config = require('../../config');
const resend = require('./resend');
const mailto = require('./mailto');

const providerName = () => (config.resendKey ? 'resend' : 'mailto');

// Resolves {mode:'resend', id} or {mode:'mailto', mailto, copyText, ...}. Throws on provider failure.
async function send(msg) {
  return config.resendKey ? resend.send(msg) : mailto.build(msg);
}

module.exports = { send, providerName };
