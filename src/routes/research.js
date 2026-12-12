// Research status and job polling. Jobs are created from an event (POST /events/:id/discover).
const express = require('express');
const { wrap, must } = require('../http');
const { getOwned } = require('./common');
const research = require('../services/research');

const router = express.Router();
router.get('/status', (req, res) => res.json(research.status()));
router.get('/jobs/:id', wrap(async (req, res) => {
  const j = await getOwned(req.db, 'research_jobs', req.params.id, 'Job');
  res.json({ id: j.id, event_id: j.event_id, status: j.status, result: j.result, error: j.error, created_at: j.created_at });
}));
module.exports = router;
