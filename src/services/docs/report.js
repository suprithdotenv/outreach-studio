// Sponsor report PDF + public HTML. Only facts the organiser supplied (stats, photos, summary) and tracked deliverables appear.
const { Pdf } = require('../pdf');
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STAT_LABELS = { attendance: 'Attendance', reach: 'Social reach', impressions: 'Impressions', registrations: 'Registrations', footfall: 'Footfall at the sponsor stall' };
const num = (v) => Number(v).toLocaleString('en-IN');
const statRows = (stats) => Object.entries(stats || {}).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [STAT_LABELS[k] || k, typeof v === 'number' ? num(v) : String(v)]);

function pdf({ event: ev, report, deliverables, sponsor, org, branding }) {
  const p = new Pdf({ footer: (branding ? 'Made with Reachwise  |  ' : '') + (org && org.name !== 'My organisation' ? org.name : ''), title: `${ev.name} sponsor report` });
  p.band([0.36, 0.36, 0.94], 140); p.y = p.H - 66;
  p.text(sponsor ? `Sponsor report for ${sponsor}` : 'Sponsor report', { size: 11, color: [1, 1, 1] }); p.text(ev.name, { size: 26, bold: true, color: [1, 1, 1] });
  p.text([ev.city, ev.event_date].filter(Boolean).join('  |  '), { size: 12, color: [1, 1, 1] }); p.y = p.H - 165;
  if (report.summary) { p.h2('Summary'); p.p(report.summary); }
  const rows = statRows(report.stats); if (rows.length) { p.h2('Results'); p.table([['Measure', 'Result'], ...rows], [0.6, 0.4]); }
  if (deliverables.length) { p.h2('What we delivered'); p.table([['Deliverable', 'Status', 'Proof'], ...deliverables.map((d) => [d.title, d.status === 'done' ? 'Delivered' : d.status === 'doing' ? 'In progress' : 'Pending', d.proof_url || ''])], [0.45, 0.2, 0.35]); }
  const photos = (report.photos || []); if (photos.length) { p.h2('Photos'); p.bullets(photos.map((x) => `${x.caption || 'Photo'}: ${x.url}`)); }
  p.small('Figures are provided by the organiser.');
  return p.build();
}

function html({ event: ev, report, deliverables, sponsor, org, branding }) {
  const rows = statRows(report.stats);
  return `<h1>${esc(ev.name)}</h1><p class="m">${esc([sponsor ? 'Sponsor report for ' + sponsor : 'Sponsor report', ev.city, ev.event_date].filter(Boolean).join(' · '))}</p>
${report.summary ? `<h2>Summary</h2><p>${esc(report.summary)}</p>` : ''}
${rows.length ? `<h2>Results</h2><table>${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>` : ''}
${deliverables.length ? `<h2>What we delivered</h2><ul>${deliverables.map((d) => `<li><b>${esc(d.title)}</b>: ${d.status === 'done' ? 'Delivered' : d.status === 'doing' ? 'In progress' : 'Pending'}${/^https:\/\//.test(d.proof_url || '') ? ` (<a href="${esc(d.proof_url)}" rel="noopener noreferrer">proof</a>)` : ''}</li>`).join('')}</ul>` : ''}
${(report.photos || []).length ? `<h2>Photos</h2><ul>${report.photos.filter((x) => /^https:\/\//.test(x.url)).map((x) => `<li><a href="${esc(x.url)}" rel="noopener noreferrer">${esc(x.caption || 'Photo')}</a></li>`).join('')}</ul>` : ''}
<p class="m">Figures are provided by the organiser.${branding ? ' Made with Reachwise.' : ''}</p>`;
}
module.exports = { pdf, html };
