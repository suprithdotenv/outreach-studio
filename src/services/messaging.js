// Shared message/lead side-effects used by routes, the sequencer, the webhook and the unsubscribe page.
// Every function takes (db, userId, ...) and scopes writes by user_id, so it works with both the
// per-user (RLS) client and the service-role client.
const { HttpError, must } = require('../http');
const { validateMessage } = require('./safety');

const BLOCKED_STATUSES = ['do_not_contact', 'replied'];

const vFields = (v) => ({
  validation_result: v.result, severity: v.severity, issues: v.issues,
  explanation: v.explanation, suggestion: v.suggestion,
});

// Compliance state that automatic flows (stage moves, replies, webhooks) must never overwrite.
// Only an explicit status change by the user (PUT /leads/:id) may lift do_not_contact; unsubscribed_at is never lifted.
const isLocked = (lead) => lead.status === 'do_not_contact' || !!lead.unsubscribed_at;
const leadBlocked = (lead) => BLOCKED_STATUSES.includes(lead.status) || !!lead.unsubscribed_at;

function assertContactable(lead) {
  if (leadBlocked(lead)) {
    throw new HttpError(409, `Lead is marked ${lead.unsubscribed_at ? 'unsubscribed' : lead.status}; no outreach allowed`);
  }
}

async function logEvent(db, userId, row) {
  must(await db.from('outreach_history').insert({ user_id: userId, message_id: null, ...row }));
}

async function stopEnrollments(db, userId, leadId, status) {
  must(await db.from('enrollments').update({ status, next_send_at: null })
    .eq('user_id', userId).eq('lead_id', leadId).in('status', ['active', 'paused']));
}

async function addSuppression(db, userId, email, reason) {
  if (!email) return;
  const { error } = await db.from('suppressions').insert({ user_id: userId, email: email.toLowerCase(), reason });
  if (error && error.code !== '23505') throw new HttpError(500, 'Could not record suppression');
}

async function isSuppressed(db, userId, email) {
  if (!email) return false;
  const rows = must(await db.from('suppressions').select('id').eq('user_id', userId).eq('email', email.toLowerCase()).limit(1));
  return rows.length > 0;
}

// Side effects of a lead status change (the status itself is already written).
async function onStatusChange(db, userId, lead, newStatus, { quiet = false } = {}) {
  if (newStatus === 'replied' || newStatus === 'do_not_contact') {
    must(await db.from('follow_ups').update({ status: 'skipped' }).eq('user_id', userId).eq('lead_id', lead.id).eq('status', 'pending'));
    await stopEnrollments(db, userId, lead.id, newStatus === 'replied' ? 'replied' : 'stopped');
  }
  if (newStatus === 'replied') {
    if (['new', 'contacted'].includes(lead.pipeline_stage || 'new')) {
      must(await db.from('leads').update({ pipeline_stage: 'replied' }).eq('user_id', userId).eq('id', lead.id));
    }
  }
  if (newStatus === 'do_not_contact') await addSuppression(db, userId, lead.email, 'do_not_contact');
  if (lead.status === 'do_not_contact' && newStatus !== 'do_not_contact' && lead.email && !lead.unsubscribed_at) {
    must(await db.from('suppressions').delete().eq('user_id', userId).eq('email', lead.email.toLowerCase()).eq('reason', 'do_not_contact'));
  }
  if (!quiet && (newStatus === 'replied' || newStatus === 'do_not_contact')) {
    await logEvent(db, userId, {
      lead_id: lead.id, channel: 'linkedin',
      direction: newStatus === 'replied' ? 'inbound' : 'system',
      event: `status_${newStatus}`,
      content: newStatus === 'replied' ? 'Lead marked as replied' : 'Lead marked as do not contact',
    });
  }
}

// Record a reply (manual button or inbound webhook): lead -> replied, sequence stops, reply logged.
async function recordReply(db, userId, lead, { content = null, channel = 'email', source = 'manual' } = {}) {
  // A do-not-contact / unsubscribed lead keeps that status (and its suppression); the reply is still logged.
  if (lead.status !== 'replied' && !isLocked(lead)) {
    must(await db.from('leads').update({ status: 'replied' }).eq('user_id', userId).eq('id', lead.id));
    await onStatusChange(db, userId, lead, 'replied', { quiet: true });
  }
  if (['researched', 'contacted'].includes(lead.deal_stage || 'researched')) must(await db.from('leads').update({ deal_stage: 'replied' }).eq('user_id', userId).eq('id', lead.id));
  await require('./outlog').log(db, { userId, orgId: lead.org_id || null, eventId: lead.event_id || null, leadId: lead.id, companyId: lead.company_id || null, type: 'replied', payload: { source, channel } });
  await logEvent(db, userId, {
    lead_id: lead.id, channel, direction: 'inbound', event: 'reply_received',
    content: content ? String(content).slice(0, 5000) : `Reply recorded (${source})`,
  });
}

// Approve a pending message after server-side re-validation. Throws HttpError.
async function approveMessage(db, userId, m) {
  if (m.approval_status !== 'pending') throw new HttpError(409, `Only pending messages can be approved (status: ${m.approval_status})`);
  const lead = must(await db.from('leads').select('*').eq('id', m.lead_id).maybeSingle());
  if (!lead) throw new HttpError(404, 'Lead not found');
  assertContactable(lead);
  const v = await validateMessage(m);
  const fields = vFields(v);
  if (v.result !== 'PASS') {
    must(await db.from('generated_messages').update(fields).eq('id', m.id));
    throw new HttpError(400, 'Message failed safety validation and cannot be approved', { validation: v });
  }
  const row = must(await db.from('generated_messages').update({ ...fields, approval_status: 'approved' })
    .eq('id', m.id).eq('approval_status', 'pending').eq('body', m.body).select().maybeSingle());
  if (!row) throw new HttpError(409, 'Message changed while approving; reload and try again');
  return row;
}

async function withLeads(db, messages) {
  if (!messages.length) return messages;
  const leads = must(await db.from('leads').select('id,name,email,company,job_title,status,linkedin_url'));
  const byId = Object.fromEntries(leads.map((l) => [l.id, l]));
  return messages.map((m) => ({ ...m, lead: byId[m.lead_id] || null }));
}

module.exports = {
  BLOCKED_STATUSES, vFields, isLocked, leadBlocked, assertContactable, logEvent, stopEnrollments,
  addSuppression, isSuppressed, onStatusChange, recordReply, approveMessage, withLeads,
};
