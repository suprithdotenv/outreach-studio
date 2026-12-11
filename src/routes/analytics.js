const express = require('express');
const { HttpError, wrap, must, fetchAll } = require('../http');

const router = express.Router();
const DAY = 24 * 3600 * 1000;
const dayKey = (d) => new Date(d).toISOString().slice(0, 10);

// Counts are computed from outreach_history / leads / enrollments (real rows only). Days are UTC.
router.get('/', wrap(async (req, res) => {
  const range = req.query.range === undefined ? 30 : Number(req.query.range);
  if (![7, 30, 90].includes(range)) throw new HttpError(400, 'range must be 7, 30 or 90');
  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  const since = new Date(today.getTime() - (range - 1) * DAY);
  const events = await fetchAll(() => req.db.from('outreach_history').select('event,direction,lead_id,created_at')
    .gte('created_at', since.toISOString()).order('created_at', { ascending: true }), { maxPages: 20 });

  const series = [];
  const byDay = {};
  for (let i = 0; i < range; i++) {
    const k = dayKey(since.getTime() + i * DAY);
    byDay[k] = { date: k, sent: 0, replies: 0, unsubscribes: 0 };
    series.push(byDay[k]);
  }
  const tot = { sent: 0, replies: 0, unsubscribes: 0 };
  for (const e of events) {
    const d = byDay[dayKey(e.created_at)];
    if (!d) continue;
    if (e.event === 'email_sent') { d.sent++; tot.sent++; }
    else if (e.direction === 'inbound' && (e.event === 'reply_received' || e.event === 'status_replied')) { d.replies++; tot.replies++; }
    else if (e.event === 'unsubscribed') { d.unsubscribes++; tot.unsubscribes++; }
  }

  const count = async (table, f = (q) => q) => {
    const { count: n, error } = await f(req.db.from(table).select('id', { count: 'exact', head: true }));
    if (error) throw new HttpError(500, 'Database error');
    return n || 0;
  };
  const [enrolled, meeting, won, replied] = await Promise.all([
    count('enrollments'),
    count('leads', (q) => q.eq('pipeline_stage', 'meeting')),
    count('leads', (q) => q.eq('pipeline_stage', 'won')),
    count('leads', (q) => q.eq('status', 'replied')),
  ]);
  const sentLeads = await fetchAll(() => req.db.from('outreach_history').select('lead_id').eq('event', 'email_sent'), { maxPages: 20 });
  res.json({
    range, ...tot,
    reply_rate: tot.sent ? Math.round((tot.replies / tot.sent) * 1000) / 10 : 0,
    // Funnel is all-time and lead-based: enrolled enrollments, leads emailed at least once, leads with status replied,
    // leads currently in the meeting / won pipeline stages.
    funnel: { enrolled, sent: new Set(sentLeads.map((r) => r.lead_id)).size, replied, meeting, won },
    series,
  });
}));

module.exports = router;
