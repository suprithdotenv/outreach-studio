const express = require('express');
const { HttpError, wrap, must, fetchAll } = require('../http');
const { requireUuid } = require('../validate');
const { getOwned } = require('./common');

const router = express.Router();
const STATUSES = ['active', 'paused', 'completed', 'replied', 'unsubscribed', 'stopped'];

router.get('/', wrap(async (req, res) => {
  const qs = req.query;
  const rows = await fetchAll(() => {
    let q = req.db.from('enrollments').select('*').order('created_at', { ascending: false });
    if (qs.campaign !== undefined) q = q.eq('campaign_id', requireUuid(qs.campaign, 'campaign'));
    if (qs.status !== undefined) {
      if (!STATUSES.includes(qs.status)) throw new HttpError(400, 'Invalid status filter');
      q = q.eq('status', qs.status);
    }
    return q;
  }, { maxPages: 2 });
  const leads = must(await req.db.from('leads').select('id,name,email,company,status,pipeline_stage'));
  const byId = Object.fromEntries(leads.map((l) => [l.id, l]));
  res.json(rows.map((e) => ({ ...e, lead: byId[e.lead_id] || null })));
}));

router.post('/:id/stop', wrap(async (req, res) => {
  const e = await getOwned(req.db, 'enrollments', req.params.id, 'Enrollment');
  if (!['active', 'paused'].includes(e.status)) throw new HttpError(409, `Enrollment is already ${e.status}`);
  res.json(must(await req.db.from('enrollments').update({ status: 'stopped', next_send_at: null }).eq('id', e.id).select().single()));
}));

module.exports = router;
