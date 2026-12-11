// Fallback when no email provider is configured: nothing is sent. The UI shows a mailto link and
// copy text, and the user confirms with "mark sent" after sending it themselves.
function build({ to, subject, text }) {
  const mailto = `mailto:${encodeURIComponent(to).replace(/%40/g, '@')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
  return { mode: 'mailto', to, subject, body: text, mailto, copyText: `To: ${to}\nSubject: ${subject}\n\n${text}` };
}

module.exports = { build };
