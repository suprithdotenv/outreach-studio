const express = require('express');
const { wrap, must } = require('../http');
const { validateCampaign } = require('../validate');
const { getOwned } = require('./common');
const { HttpError } = require('../http');

const router = express.Router();

router.get('/', wrap(async (req, res) => {
  res.json(must(await req.db.from('campaigns').select('*').order('created_at', { ascending: false })));
}));

router.post('/', wrap(async (req, res) => {
  const data = validateCampaign(req.body);
  const row = must(await req.db.from('campaigns').insert({ ...data, user_id: req.user.id }).select().single());
  res.status(201).json(row);
}));

router.get('/:id', wrap(async (req, res) => {
  res.json(await getOwned(req.db, 'campaigns', req.params.id, 'Campaign'));
}));

router.put('/:id', wrap(async (req, res) => {
  await getOwned(req.db, 'campaigns', req.params.id, 'Campaign');
  const data = validateCampaign(req.body, { partial: true });
  if (!Object.keys(data).length) throw new HttpError(400, 'No fields to update');
  res.json(must(await req.db.from('campaigns').update(data).eq('id', req.params.id).select().single()));
}));

router.delete('/:id', wrap(async (req, res) => {
  await getOwned(req.db, 'campaigns', req.params.id, 'Campaign');
  must(await req.db.from('campaigns').delete().eq('id', req.params.id));
  res.status(204).end();
}));

module.exports = router;
