// Document kit templates: deck, one-pager, simple agreement, NGO/CSR pack, creator media kit. Facts come only from the event profile
// and the organiser's profile; amounts are derived from the target (labelled as suggestions). Nothing is invented.
const { Pdf } = require('../pdf');

const inr = (n) => 'Rs ' + Number(Math.round(n)).toLocaleString('en-IN');
const round = (n) => (n >= 100000 ? Math.round(n / 10000) * 10000 : n >= 10000 ? Math.round(n / 1000) * 1000 : Math.max(500, Math.round(n / 500) * 500));
const aud = (ev) => { const a = ev.audience || {}; return [a.size ? `about ${Number(a.size).toLocaleString('en-IN')} people` : '', a.age ? `aged ${a.age}` : '', a.interests && a.interests.length ? `interested in ${a.interests.join(', ')}` : ''].filter(Boolean).join(', '); };

// Tiered packages scaled to the target (a suggestion the organiser can edit before sending).
function tiers(ev) {
  const t = Number(ev.target_amount) || 0; const offer = ev.offer && ev.offer.length ? ev.offer : ['logo on banner', 'social media mention'];
  const base = t || 50000;
  const T = [
    { name: 'Title sponsor', amount: round(base * 0.35), perks: ['Event named with the sponsor', ...offer, 'Logo on all materials and the stage', 'Post-event report'] },
    { name: 'Gold', amount: round(base * 0.2), perks: [...offer.slice(0, 3), 'Logo on banner', 'Social media posts'] },
    { name: 'Silver', amount: round(base * 0.1), perks: [...offer.slice(0, 2), 'Logo on banner'] },
    { name: 'In-kind partner', amount: null, perks: ['Food, prizes, printing, venue or products at fair value', 'Logo and a thank-you mention'] },
  ];
  return T.map((x) => ({ ...x, perks: [...new Set(x.perks)] }));
}
const header = (pdf, ev, org, label) => { pdf.band([0.36, 0.36, 0.94], 150); pdf.y = pdf.H - 70; pdf.text(label, { size: 11, color: [1, 1, 1] }); pdf.text(ev.name, { size: 28, bold: true, color: [1, 1, 1] }); pdf.text([ev.city, ev.event_date].filter(Boolean).join('  |  '), { size: 12, color: [1, 1, 1] }); pdf.y = pdf.H - 175; };
const contact = (pdf, org, profile) => { pdf.h2('Contact'); pdf.bullets([`${(profile && (profile.sender_name || profile.full_name)) || '[Your name]'}, ${org.name !== 'My organisation' ? org.name : 'organiser'}`, (profile && (profile.reply_to || profile.sender_email)) || '[email]'].filter(Boolean)); };
const footer = (org, brand) => (brand ? 'Made with Reachwise' : '') + (org && org.name && org.name !== 'My organisation' ? `${brand ? '   |   ' : ''}${org.name}` : '');

function deck({ event: ev, org, profile, branding }) {
  const pdf = new Pdf({ footer: footer(org, branding), title: `${ev.name} sponsorship deck` });
  header(pdf, ev, org, 'Sponsorship deck');
  pdf.h2('About the event'); pdf.p(`${ev.name}${ev.event_type ? ` is a ${ev.event_type}` : ''}${ev.city ? ` in ${ev.city}` : ''}${ev.event_date ? ` on ${ev.event_date}` : ''}.`);
  if (aud(ev)) pdf.p(`Audience: ${aud(ev)}.`);
  if ((ev.credibility || []).length) { pdf.h2('Why trust us'); pdf.bullets(ev.credibility); }
  pdf.h2('Sponsorship packages');
  pdf.table([['Package', 'Contribution', 'What you get'], ...tiers(ev).map((t) => [t.name, t.amount ? inr(t.amount) : 'In kind', t.perks.join('; ')])], [0.22, 0.2, 0.58]);
  pdf.small('Amounts are suggestions based on our target and can be adjusted to fit your goals.');
  if (ev.target_amount) pdf.p(`We are raising ${inr(ev.target_amount)} in total${ev.money_needed_by ? ` by ${ev.money_needed_by}` : ''}.`);
  pdf.h2('What happens next'); pdf.bullets(['Tell us the package that suits you, or propose your own.', 'We confirm the deliverables in writing.', 'After the event you receive a report with photos, attendance and reach.']);
  contact(pdf, org, profile);
  return pdf.build();
}
function onePager({ event: ev, org, profile, branding }) {
  const pdf = new Pdf({ footer: footer(org, branding), title: `${ev.name} one-pager` });
  header(pdf, ev, org, 'Sponsorship one-pager');
  pdf.h2('The event'); pdf.p(`${ev.name}${ev.city ? ', ' + ev.city : ''}${ev.event_date ? ', ' + ev.event_date : ''}. ${aud(ev) ? 'Audience: ' + aud(ev) + '.' : ''}`);
  pdf.h2('How you can support'); pdf.bullets(tiers(ev).map((t) => `${t.name}${t.amount ? ' (' + inr(t.amount) + ')' : ''}: ${t.perks.slice(0, 3).join(', ')}`));
  if ((ev.offer || []).length) { pdf.h2('What you get'); pdf.bullets(ev.offer); }
  contact(pdf, org, profile);
  return pdf.build();
}
function agreement({ event: ev, org, profile, lead }) {
  const pdf = new Pdf({ footer: 'Template for discussion. Not legal advice.', title: `${ev.name} sponsorship agreement` });
  pdf.h1('Sponsorship agreement (simple template)');
  pdf.p('This is a plain-language template for agreeing a sponsorship. Fill the blanks, and have it reviewed by someone qualified (for example your college office or a lawyer) before signing.');
  pdf.h2('1. Parties'); pdf.p(`Organiser: ${org.name !== 'My organisation' ? org.name : '[Organiser name]'}, represented by ${(profile && (profile.sender_name || profile.full_name)) || '[Your name]'}.`);
  pdf.p(`Sponsor: ${lead && lead.company ? lead.company : '[Sponsor legal name]'}, represented by [Sponsor representative].`);
  pdf.h2('2. Event'); pdf.p(`${ev.name}${ev.city ? ' in ' + ev.city : ''}${ev.event_date ? ' on ' + ev.event_date : ' on [date]'}.`);
  pdf.h2('3. Sponsorship'); pdf.p(`Cash contribution: ${lead && lead.deal_amount ? inr(lead.deal_amount) : '[amount]'}. In-kind contribution: ${lead && lead.deal_in_kind ? lead.deal_in_kind : '[description and agreed value, or "none"]'}. Payment due by: [date], by [bank transfer / UPI]. Any GST or tax invoice: [details].`);
  pdf.h2('4. What the organiser provides'); pdf.bullets((ev.offer || []).length ? ev.offer : ['[list each deliverable, for example logo on banner, stall, social posts]']);
  pdf.p('Each deliverable has an owner and a date in the deliverables tracker. The organiser will send the sponsor a short report with photos and attendance after the event.');
  pdf.h2('5. Use of names and logos'); pdf.p('Each party may use the other\'s name and logo only for this event and only as agreed here. Artwork is supplied by the sponsor and approved before printing.');
  pdf.h2('6. Changes and cancellation'); pdf.p('If the event is postponed or cancelled, the parties will agree in writing whether the sponsorship moves to the new date or is returned. [Fill in refund terms.]');
  pdf.h2('7. Conduct'); pdf.p('Both parties act in good faith and keep the other\'s confidential information private. No party may make claims about the other that are not true.');
  pdf.h2('Signatures'); pdf.table([['Organiser', 'Sponsor'], ['Name:\nDate:\nSignature:', 'Name:\nDate:\nSignature:']], [0.5, 0.5]);
  return pdf.build();
}
function csrPack({ event: ev, org, profile, branding }) {
  const pdf = new Pdf({ footer: footer(org, branding), title: `${ev.name} CSR proposal pack` });
  header(pdf, ev, org, 'CSR proposal pack');
  pdf.h2('Summary'); pdf.p(`We seek support for ${ev.name}${ev.city ? ' in ' + ev.city : ''}${ev.target_amount ? `, with a funding need of ${inr(ev.target_amount)}` : ''}${ev.money_needed_by ? ` by ${ev.money_needed_by}` : ''}.`);
  if (aud(ev)) { pdf.h2('Who benefits'); pdf.p(`${aud(ev)}.`); }
  if ((ev.credibility || []).length) { pdf.h2('Track record'); pdf.bullets(ev.credibility); }
  pdf.h2('Budget (fill in)'); pdf.table([['Item', 'Amount', 'Funded by'], ['[Programme cost 1]', '[amount]', '[this proposal / other]'], ['[Programme cost 2]', '[amount]', '[this proposal / other]'], ['Total', ev.target_amount ? inr(ev.target_amount) : '[total]', '']], [0.5, 0.25, 0.25]);
  pdf.h2('What the funder receives'); pdf.bullets([...(ev.offer || []), 'A utilisation summary and impact report after the programme']);
  pdf.h2('Compliance documents to attach'); pdf.bullets(['Registration certificate of the organisation', 'Tax exemption certificates, where applicable (for example 12A and 80G)', 'PAN and bank details of the organisation', 'Latest audited financial statements', 'Signatory authorisation letter']);
  pdf.small('Check each funder\'s own CSR application requirements; they differ.');
  contact(pdf, org, profile);
  return pdf.build();
}
function mediaKit({ event: ev, org, profile, branding }) {
  const pdf = new Pdf({ footer: footer(org, branding), title: `${ev.name} media kit` });
  header(pdf, ev, org, 'Creator media kit');
  const a = ev.audience || {};
  pdf.h2('Audience'); pdf.table([['Metric', 'Value'], ['Followers / subscribers', a.size ? Number(a.size).toLocaleString('en-IN') : '[add]'], ['Age range', a.age || '[add]'], ['Interests', (a.interests || []).join(', ') || '[add]'], ['Location', ev.city || '[add]']], [0.4, 0.6]);
  pdf.h2('What I offer brands'); pdf.bullets((ev.offer || []).length ? ev.offer : ['[for example sponsored video, story mentions, product placement]']);
  if ((ev.credibility || []).length) { pdf.h2('Past work'); pdf.bullets(ev.credibility); }
  if (a.size) { const lo = round(a.size * 0.15); const hi = round(a.size * 0.6); pdf.h2('Rates'); pdf.p(`Starting point for a single post: ${inr(lo)} to ${inr(hi)}. This is a rough range from audience size alone; adjust for your niche and engagement.`); }
  contact(pdf, org, profile);
  return pdf.build();
}
const BUILDERS = { deck, one_pager: onePager, agreement, csr_pack: csrPack, media_kit: mediaKit };
const KINDS = Object.keys(BUILDERS);
const TITLES = { deck: 'Sponsorship deck', one_pager: 'One-pager', agreement: 'Agreement template', csr_pack: 'CSR proposal pack', media_kit: 'Creator media kit' };
const build = (kind, ctx) => BUILDERS[kind](ctx);
// Default attachment by sponsor size ("attach the deck, a one-pager or nothing").
function defaultAttach(tier, segment) {
  if (segment === 'creator') return 'media_kit';
  if (tier === 'csr') return segment === 'ngo' ? 'csr_pack' : 'deck';
  if (tier === 'micro') return null;
  if (tier === 'small') return 'one_pager';
  return 'deck';
}
module.exports = { KINDS, TITLES, build, tiers, defaultAttach };
