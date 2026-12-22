// Sender identity for the bot sender (Resend on the platform's domain). Users never send "as" an address they do not own:
// From is always RESEND_FROM_EMAIL, the user's name is only the display name, and replies go to the user's own email.
const config = require('../../config');

const clean = (s) => String(s || '').replace(/["<>\r\n\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
const LEAD_TAG = /^([^+@\s]+)\+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})@([^@\s]+)$/i;

// replies+<leadId>@inbound-domain, or null when inbound is not configured.
function inboundAddress(leadId) {
  const m = /^([^+@\s]+)@([^@\s]+)$/.exec(config.resendInbound);
  if (!m || !leadId) return null;
  return `${m[1]}+${leadId}@${m[2]}`;
}

// Lead id from a tagged inbound recipient, only if it is on the configured inbound address.
function leadIdFromInbound(address) {
  const m = LEAD_TAG.exec(String(address || '').trim().toLowerCase());
  if (!m || !config.resendInbound) return null;
  return `${m[1]}@${m[3]}` === config.resendInbound ? m[2] : null;
}

// The user's own address for replies (never the bot address itself).
function userReplyAddress(profile) {
  const bot = config.resendFrom.toLowerCase();
  return [profile.reply_to, profile.sender_email].map((a) => String(a || '').trim()).find((a) => a && a.toLowerCase() !== bot) || null;
}

// { from, replyTo[] } for a bot send, or { error } when the server is not set up for it.
function botEnvelope(profile, lead) {
  if (!config.resendFrom) return { error: 'RESEND_FROM_EMAIL is not set on the server, so the sending bot has no From address' };
  const user = userReplyAddress(profile);
  if (!user) return { error: 'Add your own email in Settings so sponsors can reply to you' };
  const name = clean(profile.sender_name);
  const brand = clean(config.senderBrand);
  const display = brand ? `${name} via ${brand}` : name;
  return { from: `"${display}" <${config.resendFrom}>`, replyTo: [user, inboundAddress(lead.id)].filter(Boolean) };
}

module.exports = { botEnvelope, inboundAddress, leadIdFromInbound, userReplyAddress };
