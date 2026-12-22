// Template fallback (NOT AI). Uses only fields present on the lead/campaign.
// Interpolated values must not end in sentence punctuation (avoids "Inc..").
const clean = (s) => String(s || '').trim().replace(/[.!?]+$/, '').trim();
// A prospect saved as an organisation (name == company) is greeted as a team, not by the first word of its name.
const firstName = (lead) => (clean(lead.company) && clean(lead.name) === clean(lead.company) ? `${clean(lead.company)} team` : (lead.name || '').trim().split(/\s+/)[0] || 'there');
const defaultSubject = (lead) => (clean(lead.company) ? `Quick question for ${clean(lead.company)}` : 'Quick introduction');

function role(lead) {
  const title = clean(lead.job_title); const company = clean(lead.company);
  if (title && company) return `you're ${title} at ${company}`;
  if (title) return `you work as ${title}`;
  if (company && clean(lead.name) !== company) return `you're at ${company}`;
  return null;
}

function initial({ lead, campaign, channel }) {
  if (channel === 'linkedin') { // short, fits a 200-char connection note; NOT AI (labeled provider 'template')
    const why = role(lead);
    return { subject: null, body: `Hi ${firstName(lead)}, ${why ? `I noticed ${why}. ` : ''}I'd be glad to connect.\n\nBest,\n[Your name]`.slice(0, 400) };
  }
  const why = role(lead);
  const lines = [`Hi ${firstName(lead)},`, ''];
  lines.push(why ? `I'm reaching out because ${why}${clean(lead.industry) ? ` in ${clean(lead.industry)}` : ''}.` : "I'm reaching out to introduce myself.");
  if (campaign && campaign.offer) lines.push(campaign.offer.trim().replace(/\s*$/, /[.!?]$/.test(campaign.offer.trim()) ? '' : '.'));
  else if (campaign && campaign.icp_description) lines.push(`I'm connecting with people in roles like yours: ${campaign.icp_description.trim()}`.replace(/\s*$/, /[.!?]$/.test(campaign.icp_description.trim()) ? '' : '.'));
  lines.push('Would you be open to a brief conversation? If this is not relevant, just let me know and I will not follow up.', '', 'Best regards,', '[Your name]');
  return { subject: channel === 'email' ? defaultSubject(lead) : null, body: lines.join('\n') };
}

function followUp({ lead, channel, previous }) {
  const prevSubject = previous && previous.subject;
  const body = [
    `Hi ${firstName(lead)},`, '',
    `I'm following up on my earlier ${channel === 'email' ? 'email' : 'LinkedIn message'} in case it got buried.`,
    "I'd be glad to share more if useful. If it is not relevant, just tell me and I will close the loop.", '',
    'Best regards,', '[Your name]',
  ].join('\n');
  return { subject: channel === 'email' ? `Following up: ${prevSubject || defaultSubject(lead)}` : null, body };
}

module.exports = { initial, followUp, defaultSubject };
