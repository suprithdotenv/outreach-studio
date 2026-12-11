// The single place where "[Your name]" is resolved. Used at generation time (messages, sequence steps, follow-ups)
// and again when rendering/sending an email. Replacer functions are used so "$&" or "$1" in a name stays literal.
const NAME_PLACEHOLDER = /\[Your name\]/gi;
const LEFTOVER = /\[[^\]]{1,40}\]/;

const senderName = (profile) => String((profile && (profile.sender_name || profile.full_name)) || '').trim();

function fillPlaceholders(text, profile) {
  if (text == null) return text;
  const name = senderName(profile);
  if (!name) return String(text); // nothing to fill with; the send guard blocks leftover placeholders
  return String(text).replace(NAME_PLACEHOLDER, () => name);
}

const hasPlaceholder = (text) => LEFTOVER.test(String(text || ''));

module.exports = { fillPlaceholders, hasPlaceholder, senderName };
