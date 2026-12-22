// Funnel metrics from the outreach_events log and the deal records. Pure functions over rows so the same code serves the admin page and the ML export.
const WON = ['confirmed', 'paid', 'delivered'];
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);

function funnel(leads, { since } = {}) {
  const rows = since ? leads.filter((l) => new Date(l.created_at) >= since) : leads;
  const contacted = rows.filter((l) => l.deal_stage !== 'researched');
  const replied = rows.filter((l) => ['replied', 'negotiating', ...WON].includes(l.deal_stage) || l.status === 'replied');
  const won = rows.filter((l) => WON.includes(l.deal_stage));
  const raised = won.reduce((a, l) => a + (Number(l.deal_amount) || 0), 0);
  return { prospects: rows.length, contacted: contacted.length, replied: replied.length, yes: won.length, raised, reply_rate: pct(replied.length, contacted.length), yes_rate: pct(won.length, contacted.length), yes_per_reply: pct(won.length, replied.length), avg_deal: won.length ? Math.round(raised / won.length) : null };
}
const group = (leads, keyFn) => { const m = {}; for (const l of leads) { const k = keyFn(l) || 'unknown'; (m[k] = m[k] || []).push(l); } return Object.entries(m).map(([k, v]) => ({ key: k, ...funnel(v) })).sort((a, b) => b.contacted - a.contacted); };

function build({ leads, events, orgs, outreach }) {
  const byType = {}; for (const e of outreach) byType[e.type] = (byType[e.type] || 0) + 1;
  const sent = outreach.filter((e) => e.type === 'sent'); const edited = sent.filter((e) => e.payload && e.payload.edited).length;
  const byModel = {}; for (const e of sent) { const k = e.model_version || 'unknown'; byModel[k] = byModel[k] || { sent: 0, replied: 0 }; byModel[k].sent++; }
  const repliedLeads = new Set(outreach.filter((e) => e.type === 'replied').map((e) => e.lead_id));
  for (const e of sent) if (repliedLeads.has(e.lead_id)) byModel[e.model_version || 'unknown'].replied++;
  return {
    totals: { organisations: orgs.length, events: events.length, ...funnel(leads) },
    by_tier: group(leads, (l) => l.tier), by_channel: group(leads, (l) => l.channel_best), by_segment: group(leads.map((l) => ({ ...l, seg: (events.find((e) => e.id === l.event_id) || {}).segment })), (l) => l.seg), by_source: group(leads, (l) => l.source),
    drafts: { sent: sent.length, edited_before_send: edited, edit_rate: pct(edited, sent.length) },
    prompt_versions: Object.entries(byModel).map(([model, v]) => ({ model, sent: v.sent, replied: v.replied, reply_rate: pct(v.replied, v.sent) })),
    event_counts: byType,
  };
}
module.exports = { funnel, build, WON, pct };
