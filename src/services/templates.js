// Template fallback (NOT AI). Uses only fields present on the lead/campaign.
const firstName = (lead) => (lead.name || '').trim().split(/\s+/)[0] || 'there';
const defaultSubject = (lead) => (lead.company ? `Quick question for ${lead.company}` : 'Quick introduction');

function role(lead) {
  if (lead.job_title && lead.company) return `you're ${lead.job_title} at ${lead.company}`;
  if (lead.job_title) return `you work as ${lead.job_title}`;
  if (lead.company) return `you're at ${lead.company}`;
  return null;
}

function initial({ lead, campaign, channel }) {
  const why = role(lead);
  const lines = [`Hi ${firstName(lead)},`, ''];
  lines.push(why ? `I'm reaching out because ${why}${lead.industry ? ` in ${lead.industry}` : ''}.` : "I'm reaching out to introduce myself.");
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
