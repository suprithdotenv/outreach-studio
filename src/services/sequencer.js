// Send guard, email sending, enrollment advancing, and the cron runner.
const { HttpError, must } = require('../http');
const { validateMessage } = require('./safety');
const llm = require('./llm');
const email = require('./email');
const unsub = require('./unsub');
const limits = require('./limits');
const msg = require('./messaging');
const { fillPlaceholders, hasPlaceholder } = require('./placeholders');
const storage = require('./storage');

const DAY = 24 * 3600 * 1000;
const LEASE_MS = 60 * 60 * 1000;
const STUCK_MS = 15 * 60 * 1000; // a 'queued' send older than this is considered abandoned and may be claimed again

const fail = (status, code, error, extra) => ({ ok: false, status, code, error, ...extra });

async function getProfile(db, userId) {
  const p = must(await db.from('profiles').select('*').eq('id', userId).maybeSingle());
  const cfg = require('../config');
  const out = { daily_limit: 30, timezone: 'UTC', ...(p || {}) };
  if (cfg.dailyEmailLimit) out.daily_limit = Math.min(out.daily_limit, cfg.dailyEmailLimit); // env cap
  return out;
}

// Plain-text email: body with the sender name filled in, signature, and a mandatory unsubscribe footer.
function renderEmail(message, lead, profile) {
  const link = unsub.url(lead.user_id, lead.id);
  const body = fillPlaceholders(message.body, profile);
  const text = [
    body.trim(),
    profile.signature ? `\n${profile.signature.trim()}` : '',
    `\n--\n${profile.physical_address.trim()}\nDon't want these emails? Unsubscribe: ${link}`,
  ].join('\n');
  const headers = {
    'List-Unsubscribe': `<${link}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };
  return { text, headers, link };
}

// All send guards. Returns null when allowed, else a failure object. May demote a message that no longer passes safety.
async function guard(db, userId, m, ctx, { now, enforceWindow }) {
  const { lead, profile, enrollment, campaign } = ctx;
  if (m.channel !== 'email') return fail(400, 'not_email', 'Only email messages can be sent from here; LinkedIn messages are copy-only');
  if (m.approval_status === 'sent' || m.send_status === 'sent') return fail(409, 'already_sent', 'This message was already sent');
  if (m.approval_status !== 'approved') return fail(409, 'not_approved', 'Only approved messages can be sent');
  if (msg.leadBlocked(lead)) return fail(409, 'lead_blocked', `Lead is ${lead.unsubscribed_at ? 'unsubscribed' : lead.status}; sending is blocked`);
  if (!lead.email) return fail(400, 'no_email', 'Lead has no email address');
  if (await msg.isSuppressed(db, userId, lead.email)) return fail(409, 'suppressed', 'This address is on the suppression list');
  if (enrollment && enrollment.status !== 'active') return fail(409, 'enrollment_inactive', `Enrollment is ${enrollment.status}`);
  const v = await validateMessage(m);
  if (v.result !== 'PASS') {
    must(await db.from('generated_messages').update({ ...msg.vFields(v), approval_status: 'pending' }).eq('id', m.id).eq('user_id', userId));
    return fail(400, 'safety_fail', 'Message failed safety validation and cannot be sent', { validation: v });
  }
  const missing = ['sender_name', 'sender_email', 'physical_address'].filter((k) => !profile[k]);
  if (missing.length) return fail(400, 'profile_incomplete', `Complete your settings before sending: ${missing.join(', ')}`, { missing });
  if (hasPlaceholder(fillPlaceholders(m.subject, profile)) || hasPlaceholder(fillPlaceholders(m.body, profile))) {
    return fail(400, 'placeholder_unresolved', 'The message still contains a [placeholder]; edit it before sending');
  }
  if (!unsub.configured()) return fail(500, 'unsub_not_configured', 'UNSUB_SECRET is not configured on the server');
  if (await limits.sentToday(db, userId, profile.timezone, now) >= profile.daily_limit) {
    return fail(429, 'daily_limit', `Daily send limit (${profile.daily_limit}) reached; it will retry later`);
  }
  if (enforceWindow && !limits.inWindow(campaign, profile.timezone, now)) return fail(409, 'outside_window', 'Outside the campaign send window');
  return null;
}

// Attached documents (PDFs) for an approved message: only documents of the message's own event.
async function loadAttachments(db, userId, m) {
  const ids = Array.isArray(m.attach_doc_ids) ? m.attach_doc_ids : [];
  if (!ids.length || !m.event_id) return [];
  const rows = must(await db.from('documents').select('*').in('id', ids).eq('event_id', m.event_id));
  const out = [];
  for (const d of rows) { try { out.push({ filename: `${d.title.replace(/[^a-zA-Z0-9._ -]/g, '_')}.pdf`, content: await storage.get(d.storage_path), mime: d.mime }); } catch (e) { /* file missing: skip, the user is told in the UI */ } }
  return out;
}

async function loadCtx(db, userId, m) {
  const lead = must(await db.from('leads').select('*').eq('user_id', userId).eq('id', m.lead_id).maybeSingle());
  if (!lead) throw new HttpError(404, 'Lead not found');
  const profile = await getProfile(db, userId);
  const enrollment = m.enrollment_id ? must(await db.from('enrollments').select('*').eq('user_id', userId).eq('id', m.enrollment_id).maybeSingle()) : null;
  const campaign = m.campaign_id ? must(await db.from('campaigns').select('*').eq('user_id', userId).eq('id', m.campaign_id).maybeSingle()) : null;
  return { lead, profile, enrollment, campaign };
}

async function advanceEnrollment(db, userId, enrollment, stepNo, now) {
  const steps = must(await db.from('sequence_steps').select('*').eq('user_id', userId).eq('campaign_id', enrollment.campaign_id));
  const next = steps.find((s) => s.step_no === stepNo + 1);
  const patch = next
    ? { current_step: stepNo + 1, next_send_at: new Date(now.getTime() + next.delay_days * DAY).toISOString(), last_sent_at: now.toISOString() }
    : { status: 'completed', next_send_at: null, last_sent_at: now.toISOString() };
  must(await db.from('enrollments').update(patch).eq('id', enrollment.id).eq('user_id', userId).eq('status', 'active').eq('current_step', stepNo));
}

async function recordSent(db, userId, m, ctx, { providerId = null, now }) {
  const { lead, enrollment } = ctx;
  const row = must(await db.from('generated_messages').update({
    approval_status: 'sent', send_status: 'sent', sent_at: now.toISOString(), provider_message_id: providerId, error: null,
  }).eq('id', m.id).eq('user_id', userId).select().maybeSingle());
  await msg.logEvent(db, userId, {
    lead_id: lead.id, message_id: m.id, channel: 'email', direction: 'outbound', event: 'email_sent',
    content: [m.subject, m.body].filter(Boolean).join('\n\n'),
  });
  const patch = {};
  if (['new', 'qualified', 'unqualified'].includes(lead.status)) patch.status = 'contacted';
  if ((lead.pipeline_stage || 'new') === 'new') patch.pipeline_stage = 'contacted';
  if ((lead.deal_stage || 'researched') === 'researched') patch.deal_stage = 'contacted';
  if (Object.keys(patch).length) must(await db.from('leads').update(patch).eq('id', lead.id).eq('user_id', userId));
  await require('./outlog').log(db, { userId, orgId: m.org_id || lead.org_id || null, eventId: m.event_id || lead.event_id || null, leadId: lead.id, companyId: lead.company_id || null, type: 'sent', modelVersion: m.prompt_version || m.provider, payload: { step: m.step_no, channel: 'email', draft_chars: (m.original_body || '').length || null, final_chars: m.body.length, edited: m.original_body != null } });
  if (enrollment && enrollment.current_step === m.step_no) await advanceEnrollment(db, userId, enrollment, m.step_no, now);
  return row;
}

// Atomically claim the message so concurrent sends cannot double-send.
// A row stuck in 'queued' (crashed/timed-out function) can be reclaimed once it is older than STUCK_MS.
async function claim(db, userId, m) {
  const base = () => db.from('generated_messages').update({ send_status: 'queued', error: null })
    .eq('id', m.id).eq('user_id', userId).eq('approval_status', 'approved').eq('body', m.body);
  const row = must(await base().in('send_status', ['none', 'failed']).select().maybeSingle());
  if (row) return row;
  return must(await base().eq('send_status', 'queued').lt('updated_at', new Date(Date.now() - STUCK_MS).toISOString()).select().maybeSingle());
}

// User-initiated reset of a stuck 'queued' send. The provider may or may not have delivered it, so a resend can duplicate.
async function resetStuck(db, userId, m) {
  if (m.send_status !== 'queued') return fail(409, 'not_queued', 'This message is not stuck in the sending state');
  const row = must(await db.from('generated_messages').update({ send_status: 'failed', error: 'Send was interrupted and reset manually. Check your email provider before sending again to avoid a duplicate.' })
    .eq('id', m.id).eq('user_id', userId).eq('send_status', 'queued').eq('approval_status', 'approved').select().maybeSingle());
  if (!row) return fail(409, 'conflict', 'Message changed; reload and try again');
  return { ok: true, message: row };
}

// Send (or, in mailto mode, prepare) an approved email. Resolves {ok:true, mode, ...} or {ok:false, status, code, error}.
// confirm=true is the user's "I sent it myself" confirmation in mailto mode.
async function sendMessage(db, userId, m, { now = new Date(), enforceWindow = false, confirm = false } = {}) {
  const ctx = await loadCtx(db, userId, m);
  ctx.lead.user_id = userId;
  const blocked = await guard(db, userId, m, ctx, { now, enforceWindow });
  if (blocked) return blocked;
  const { lead, profile } = ctx;
  const prov = await email.resolve(db, userId);
  const mode = prov.name;
  if (mode === 'gmail') profile.sender_email = prov.account.address; // Gmail always sends as the connected account
  let envelope = { from: `${String(profile.sender_name).replace(/[<>"\r\n]/g, '')} <${profile.sender_email}>`, replyTo: profile.reply_to || undefined };
  if (mode === 'resend' && !confirm) { // bot sender: From is always the platform address; replies go to the user
    envelope = require('./email/identity').botEnvelope(profile, lead);
    if (envelope.error) return fail(503, 'sender_not_configured', envelope.error);
  }
  const rendered = renderEmail(m, lead, profile);
  const subject = fillPlaceholders(m.subject, profile);
  const attachments = await loadAttachments(db, userId, m);

  if (mode !== 'mailto' && lead.company_id) { // fictional demo sponsors must never receive real mail
    const co = must(await db.from('companies').select('source').eq('id', lead.company_id).maybeSingle());
    if (co && co.source === 'demo') return fail(409, 'demo_data', 'This sponsor is demo data, so no real email is sent. Use "copy" to try the flow, or run a real search.');
  }
  if (mode === 'mailto' && !confirm) {
    return { ok: true, mode: 'mailto', sent: false, ...require('./email/mailto').build({ to: lead.email, subject, text: rendered.text, attachments }) };
  }
  if (!(await claim(db, userId, m))) return fail(409, 'conflict', 'Message changed or is already being sent; reload and try again');

  let providerId = null;
  if (mode !== 'mailto' && !confirm) { // confirm = user already sent it themselves; only record it
    try {
      const out = await email.send({
        from: envelope.from, to: lead.email, replyTo: envelope.replyTo, subject, text: rendered.text, headers: rendered.headers, attachments,
      }, prov);
      providerId = out.id;
    } catch (e) {
      must(await db.from('generated_messages').update({ send_status: 'failed', error: String(e.message).slice(0, 300) }).eq('id', m.id).eq('user_id', userId));
      return fail(502, 'provider_error', 'The email provider rejected or failed the send; it can be retried');
    }
  }
  const row = await recordSent(db, userId, m, ctx, { providerId, now });
  return { ok: true, mode, sent: true, message: row };
}

// ---- generation for sequence steps ----
async function generateStepMessage(db, userId, { enrollment, lead, campaign, step, previous, onlyPass = false }) {
  const gen = await llm.generateMessage({
    lead, campaign, channel: 'email', profile: await getProfile(db, userId),
    followUp: step.step_no > 1 ? { subject: previous ? previous.subject : null, body: previous ? previous.body : '' } : null,
    hint: { step_no: step.step_no, subject_hint: step.subject_hint, body_hint: step.body_hint },
  });
  const v = await validateMessage(gen);
  if (onlyPass && v.result !== 'PASS') return null;
  const { data, error } = await db.from('generated_messages').insert({
    user_id: userId, lead_id: lead.id, campaign_id: campaign.id, enrollment_id: enrollment.id, step_no: step.step_no,
    channel: 'email', subject: gen.subject, body: gen.body, provider: gen.provider, approval_status: 'pending', ...msg.vFields(v),
  }).select().single();
  if (error) {
    if (error.code === '23505') return null; // already exists (concurrent generate)
    throw new HttpError(500, 'Database error');
  }
  return { message: data, validation: v.result };
}

// ---- cron ----
// Processes due enrollments of active campaigns. Never auto-sends unapproved text; generates the next
// step as a pending draft instead. `db` is the service-role client, so every query is scoped by user_id.
async function runCron(db, { now = new Date(), cap = 100, budgetMs = 20000 } = {}) { // function maxDuration is 30s
  const started = Date.now();
  const result = { due: 0, sent: 0, drafted: 0, stopped: 0, skipped: [] };
  const campaigns = must(await db.from('campaigns').select('id,user_id').eq('status', 'active'));
  if (!campaigns.length) return result;
  const due = must(await db.from('enrollments').select('*').eq('status', 'active')
    .in('campaign_id', campaigns.map((c) => c.id)).lte('next_send_at', now.toISOString()).order('next_send_at', { ascending: true }).limit(cap));
  result.due = due.length;

  for (const e of due) {
    if (Date.now() - started > budgetMs) { result.skipped.push({ enrollment_id: e.id, reason: 'time_budget' }); continue; }
    const userId = e.user_id;
    // Lease: push next_send_at forward atomically; only the run that wins the update processes this enrollment.
    const leased = must(await db.from('enrollments').update({ next_send_at: new Date(now.getTime() + LEASE_MS).toISOString() })
      .eq('id', e.id).eq('user_id', userId).eq('status', 'active').lte('next_send_at', now.toISOString()).select().maybeSingle());
    if (!leased) continue;
    const skip = (reason) => result.skipped.push({ enrollment_id: e.id, reason });
    try {
      const lead = must(await db.from('leads').select('*').eq('user_id', userId).eq('id', e.lead_id).maybeSingle());
      if (!lead || msg.leadBlocked(lead) || !lead.email || await msg.isSuppressed(db, userId, lead.email)) {
        await msg.stopEnrollments(db, userId, e.lead_id, lead && lead.status === 'replied' ? 'replied' : (lead && lead.unsubscribed_at ? 'unsubscribed' : 'stopped'));
        result.stopped++; continue;
      }
      const campaign = campaigns.find((c) => c.id === e.campaign_id) && must(await db.from('campaigns').select('*').eq('user_id', userId).eq('id', e.campaign_id).maybeSingle());
      const steps = must(await db.from('sequence_steps').select('*').eq('user_id', userId).eq('campaign_id', e.campaign_id).order('step_no', { ascending: true }));
      const step = steps.find((s) => s.step_no === e.current_step);
      if (!campaign || !step) {
        must(await db.from('enrollments').update({ status: 'completed', next_send_at: null }).eq('id', e.id).eq('user_id', userId));
        skip('no_step'); continue;
      }
      const existing = must(await db.from('generated_messages').select('*').eq('user_id', userId)
        .eq('enrollment_id', e.id).eq('step_no', e.current_step).neq('approval_status', 'rejected'));
      let m = existing[0];
      if (!m) {
        const prev = e.current_step > 1 ? must(await db.from('generated_messages').select('*').eq('user_id', userId).eq('enrollment_id', e.id).eq('step_no', e.current_step - 1).neq('approval_status', 'rejected')).slice(-1)[0] : null;
        const made = await generateStepMessage(db, userId, { enrollment: e, lead, campaign, step, previous: prev, onlyPass: true });
        if (made) result.drafted++; else skip('draft_failed_safety');
        continue;
      }
      if (m.approval_status !== 'approved') { skip(m.approval_status === 'sent' ? 'already_sent' : 'awaiting_approval'); continue; }
      if ((await email.resolve(db, userId)).name === 'mailto') { skip('manual_send_required'); continue; }
      const out = await sendMessage(db, userId, m, { now, enforceWindow: true });
      if (out.ok) { result.sent++; continue; }
      if (['lead_blocked', 'suppressed'].includes(out.code)) { await msg.stopEnrollments(db, userId, e.lead_id, 'stopped'); result.stopped++; }
      skip(out.code);
    } catch (err) {
      console.error('cron enrollment failed:', e.id, err.message);
      skip('error');
    }
  }
  return result;
}

module.exports = { sendMessage, resetStuck, STUCK_MS, generateStepMessage, runCron, renderEmail, getProfile, guard };
