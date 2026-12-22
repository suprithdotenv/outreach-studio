// Small data helpers. `db` is the caller's RLS client for reads and user-writable tables; `admin` is the service role,
// used for tasks, events, findings and usage, and every query with it is scoped by user_id here.
const { randomUUID } = require('crypto');
const { adminDb } = require('../admin');
const { HttpError, must, dbError } = require('../http');
const findings = require('./findings');

const admin = () => {
  const a = adminDb();
  if (!a) throw new HttpError(503, 'The assistant needs SUPABASE_SERVICE_ROLE_KEY on the server');
  return a;
};

// Per person, and across everyone so that many accounts cannot run up an unbounded bill.
const GLOBAL = { turn: () => Number(process.env.BRAIN_GLOBAL_DAILY_TURNS) || 3000, task: () => Number(process.env.BRAIN_GLOBAL_DAILY_TASKS) || 300 };
const LIMITS = { turn: () => Number(process.env.BRAIN_DAILY_TURNS) || 200, task: () => Number(process.env.BRAIN_DAILY_TASKS) || 15 };

// Reserves one unit of today's allowance. The unique (user, day, kind, slot) key makes parallel requests safe.
async function reserve(userId, kind) {
  const day = new Date().toISOString().slice(0, 10);
  const all = await admin().from('brain_usage').select('id', { count: 'exact', head: true }).eq('day', day).eq('kind', kind);
  if (all.error) throw dbError(all.error);
  if (all.count >= GLOBAL[kind]()) return false;
  for (let attempt = 0; attempt < 8; attempt++) {
    const used = must(await admin().from('brain_usage').select('id').eq('user_id', userId).eq('day', day).eq('kind', kind)).length;
    if (used >= LIMITS[kind]()) return false;
    const { error } = await admin().from('brain_usage').insert({ user_id: userId, day, kind, slot: used + 1 });
    if (!error) return true;
    if (error.code !== '23505') throw dbError(error);
  }
  return false;
}

async function addMessage(db, { conversation_id, user_id, role, text, turn_id = null }) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const last = must(await db.from('brain_messages').select('seq').eq('conversation_id', conversation_id).eq('user_id', user_id).order('seq', { ascending: false }).limit(1));
    const res = await db.from('brain_messages').insert({ conversation_id, user_id, seq: (last[0] ? last[0].seq : 0) + 1, role, text, content: [{ type: 'text', text }], turn_id }).select().single();
    if (!res.error) return res.data;
    if (res.error.code !== '23505') throw dbError(res.error);
  }
  throw new HttpError(409, 'The conversation is busy');
}

async function emit(userId, conversationId, taskId, type, payload = {}) {
  must(await admin().from('brain_events').insert({ user_id: userId, conversation_id: conversationId, task_id: taskId, type, payload }));
}

const rows = async (db, table, userId, conversationId) => must(await db.from(table).select('*').eq('user_id', userId).eq('conversation_id', conversationId));

async function rankedFindings(db, userId, conversation) {
  return findings.rank(await rows(db, 'brain_findings', userId, conversation.id), conversation.objective || {});
}

async function latestTask(db, userId, conversationId) {
  const t = must(await db.from('brain_tasks').select('*').eq('user_id', userId).eq('conversation_id', conversationId).order('created_at', { ascending: false }).limit(5));
  return t.find((x) => !x.cancel_requested_at) || t[0] || null;
}
const taskView = (t) => (t ? { id: t.id, status: t.cancel_requested_at && ['queued', 'running'].includes(t.status) ? 'cancelled' : t.status, created_at: t.created_at, error: t.error, result: t.result } : null);

async function drafts(db, userId, ranked) {
  const byLead = new Map(ranked.filter((f) => f.lead_id).map((f) => [f.lead_id, f]));
  if (!byLead.size) return [];
  const ids = [...byLead.keys()];
  const messages = must(await db.from('generated_messages').select('*').eq('user_id', userId).in('lead_id', ids).neq('approval_status', 'rejected'));
  const leads = must(await db.from('leads').select('id,email').eq('user_id', userId).in('id', ids));
  return messages.map((m) => {
    const f = byLead.get(m.lead_id);
    const lead = leads.find((l) => l.id === m.lead_id);
    const to = (lead && lead.email) || null;
    return {
      message_id: m.id, lead_id: m.lead_id, finding_id: f.id, name: f.name, to,
      to_source: to && f.data.email && f.data.email.address === to ? f.data.email.url : null,
      subject: m.subject, body: m.body, approval_status: m.approval_status, validation_result: m.validation_result, validation_issues: m.issues || [], explanation: m.explanation || null, send_status: m.send_status || 'none',
    };
  });
}

module.exports = { admin, reserve, addMessage, emit, rows, rankedFindings, latestTask, taskView, drafts, randomUUID };
