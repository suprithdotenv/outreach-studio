const express = require('express');
const { HttpError, wrap } = require('../http');
const { requireUuid } = require('../validate');
const sequencer = require('../services/sequencer');
const { getOwned } = require('./common');

const router = express.Router();

// Manual immediate send. Honors every guard (approved + PASS, lead/suppression state, daily limit,
// complete sender profile, unsubscribe footer + List-Unsubscribe headers).
// Resend configured: sends and returns {mode:'resend', sent:true, message}.
// Otherwise: nothing is sent; returns {mode:'mailto', sent:false, mailto, copyText, ...}. Confirm with POST /messages/:id/mark-sent.
router.post('/:id/send', wrap(async (req, res) => {
  const m = await getOwned(req.db, 'generated_messages', requireUuid(req.params.id, 'id'), 'Message');
  const out = await sequencer.sendMessage(req.db, req.user.id, m);
  if (!out.ok) throw new HttpError(out.status, out.error, { code: out.code, validation: out.validation, missing: out.missing });
  res.json(out);
}));

// Reset a message stuck in send_status 'queued' (a send that crashed or timed out). Resending afterwards may
// duplicate the email if the provider had already delivered it; the UI warns about this.
router.post('/:id/reset-send', wrap(async (req, res) => {
  const m = await getOwned(req.db, 'generated_messages', requireUuid(req.params.id, 'id'), 'Message');
  const out = await sequencer.resetStuck(req.db, req.user.id, m);
  if (!out.ok) throw new HttpError(out.status, out.error, { code: out.code });
  res.json(out.message);
}));

module.exports = router;
