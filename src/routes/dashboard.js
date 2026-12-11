const express = require('express');
const { wrap, dbError } = require('../http');

const router = express.Router();

async function count(db, table, filters = []) {
  let q = db.from(table).select('id', { count: 'exact', head: true });
  for (const [c, v] of filters) q = q.eq(c, v);
  const { count: n, error } = await q;
  if (error) throw dbError(error);
  return n || 0;
}

router.get('/', wrap(async (req, res) => {
  const db = req.db;
  const [leads, qualified, generated, approved, sent, followups, pendingReview, activeEnrollments, emailsSent, replies1, replies2] = await Promise.all([
    count(db, 'leads'),
    count(db, 'leads', [['status', 'qualified']]),
    count(db, 'generated_messages'),
    count(db, 'generated_messages', [['approval_status', 'approved']]),
    count(db, 'generated_messages', [['approval_status', 'sent']]),
    count(db, 'follow_ups', [['status', 'pending']]),
    count(db, 'generated_messages', [['approval_status', 'pending']]),
    count(db, 'enrollments', [['status', 'active']]),
    count(db, 'outreach_history', [['event', 'email_sent']]),
    count(db, 'outreach_history', [['event', 'reply_received']]),
    count(db, 'outreach_history', [['event', 'status_replied']]),
  ]);
  res.json({
    leads, qualified, messages_generated: generated, approved, sent, followups_pending: followups,
    pending_review: pendingReview, active_enrollments: activeEnrollments, emails_sent: emailsSent, replies: replies1 + replies2,
  });
}));

module.exports = router;
