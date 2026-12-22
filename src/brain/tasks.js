// Background research tasks. A request only queues; a runner (in this process, or `npm run worker`) claims with a lease,
// heartbeats, and every write it makes afterwards requires that it still holds the lease, so a cancelled or
// reclaimed task cannot overwrite anything.
const { must, dbError, HttpError } = require('../http');
const config = require('../config');
const store = require('./store');
const research = require('./research');

const HEARTBEAT_MS = Number(process.env.BRAIN_HEARTBEAT_MS) || 2000;
const STALE_MS = 90 * 1000;
const running = new Map(); // taskId -> AbortController, for immediate cancel in the same process
let runner = research.run;
const setRunner = (r) => { runner = r || research.run; };

const inline = () => process.env.WORKER_MANUAL !== '1' && process.env.BRAIN_INLINE !== '0' && !process.env.VERCEL;

async function cancelLive(userId, conversationId) {
  const admin = store.admin();
  const live = must(await admin.from('brain_tasks').select('*').eq('user_id', userId).eq('conversation_id', conversationId).in('status', ['queued', 'running']).is('cancel_requested_at', null));
  for (const t of live) await cancel(userId, t.id);
  return live.length;
}

async function cancel(userId, taskId) {
  const admin = store.admin();
  const t = must(await admin.from('brain_tasks').select('*').eq('id', taskId).eq('user_id', userId).maybeSingle());
  if (!t) throw new HttpError(404, 'Task not found');
  if (!['queued', 'running'].includes(t.status) || t.cancel_requested_at) return t;
  const now = new Date().toISOString();
  const patch = t.status === 'queued' ? { status: 'cancelled', cancel_requested_at: now } : { cancel_requested_at: now };
  const updated = must(await admin.from('brain_tasks').update(patch).eq('id', t.id).eq('user_id', userId).select().single());
  await store.emit(userId, t.conversation_id, t.id, 'cancelled', {});
  const c = running.get(t.id);
  if (c) c.abort();
  return updated;
}

async function enqueue(userId, conversationId, params) {
  if (!(await store.reserve(userId, 'task'))) return { error: 'The daily research limit is used up. It resets tomorrow.' };
  await cancelLive(userId, conversationId);
  const res = await store.admin().from('brain_tasks').insert({ user_id: userId, conversation_id: conversationId, params }).select().single();
  if (res.error) { if (res.error.code === '23505') return { error: 'Research is already starting' }; throw dbError(res.error); }
  await store.emit(userId, conversationId, res.data.id, 'queued', {});
  if (inline()) setImmediate(() => tick().catch((e) => console.warn('research runner:', e.message)));
  return { task: res.data };
}

async function reclaim(admin) {
  const stale = new Date(Date.now() - STALE_MS).toISOString();
  const lost = must(await admin.from('brain_tasks').select('*').eq('status', 'running').lt('locked_at', stale));
  for (const t of lost) {
    const retry = t.attempts < 2 && !t.cancel_requested_at;
    const res = await admin.from('brain_tasks').update({ status: retry ? 'queued' : 'failed', lease_token: null, error: retry ? null : 'The research was interrupted' }).eq('id', t.id).eq('lease_token', t.lease_token).select();
    if (!retry && res.data && res.data.length) await store.emit(t.user_id, t.conversation_id, t.id, 'failed', { message: 'The research was interrupted' });
  }
}

async function claim(admin) {
  const queued = must(await admin.from('brain_tasks').select('*').eq('status', 'queued').order('created_at', { ascending: true }).limit(5));
  for (const t of queued) {
    const token = store.randomUUID();
    const got = must(await admin.from('brain_tasks').update({ status: 'running', lease_token: token, locked_at: new Date().toISOString(), attempts: t.attempts + 1 }).eq('id', t.id).eq('status', 'queued').select());
    if (got.length) return got[0];
  }
  return null;
}

async function execute(admin, task) {
  const ctl = new AbortController();
  running.set(task.id, ctl);
  const owned = () => admin.from('brain_tasks');
  const beat = setInterval(async () => {
    try {
      const rows = must(await owned().update({ locked_at: new Date().toISOString() }).eq('id', task.id).eq('lease_token', task.lease_token).eq('status', 'running').select());
      if (!rows.length || rows[0].cancel_requested_at) ctl.abort();
    } catch (e) { console.warn('heartbeat failed:', e.message); }
  }, HEARTBEAT_MS);
  const close = async (patch) => must(await owned().update({ ...patch, lease_token: null }).eq('id', task.id).eq('lease_token', task.lease_token).eq('status', 'running').is('cancel_requested_at', null).select()).length > 0;
  const { user_id: userId, conversation_id: conversationId } = task;
  const started = Date.now();
  try {
    const conversation = must(await admin.from('brain_conversations').select('*').eq('id', conversationId).eq('user_id', userId).single());
    await store.emit(userId, conversationId, task.id, 'started', {});
    const existing = await store.rows(admin, 'brain_findings', userId, conversationId);
    const save = async (f, { final = false } = {}) => {
      if (ctl.signal.aborted && !final) return null;
      const hit = must(await admin.from('brain_findings').select('*').eq('conversation_id', conversationId).eq('user_id', userId).eq('key', f.key).maybeSingle());
      const row = hit
        ? must(await admin.from('brain_findings').update({ name: f.name, data: f.data }).eq('id', hit.id).eq('user_id', userId).select().single())
        : must(await admin.from('brain_findings').insert({ user_id: userId, conversation_id: conversationId, task_id: task.id, key: f.key, name: f.name, data: f.data }).select().single());
      await store.emit(userId, conversationId, task.id, 'finding', { finding: { id: row.id, name: row.name, lead_id: row.lead_id || null, rank: 0, data: row.data } });
      return row;
    };
    const result = await runner(
      { objective: { ...conversation.objective }, directions: task.params.directions, focus: task.params.focus, // rows whose checks never finished are not "known", so a later run records and checks them again
        known: existing.filter((f) => !(f.data.evidence || []).some((e) => ['pending', 'unchecked'].includes(e.check))).map((f) => f.name) },
      { emit: (type, payload) => (ctl.signal.aborted ? null : store.emit(userId, conversationId, task.id, type, payload)), save, signal: ctl.signal },
    );
    if (!ctl.signal.aborted && (await close({ status: 'done', result, error: null }))) {
      await store.addMessage(admin, { conversation_id: conversationId, user_id: userId, role: 'assistant', text: result.summary });
      await store.emit(userId, conversationId, task.id, 'done', result);
    }
    console.log(JSON.stringify({ at: 'research', task: task.id, ms: Date.now() - started, found: result.found, aborted: ctl.signal.aborted }));
  } catch (e) {
    if (!ctl.signal.aborted) {
      console.warn(JSON.stringify({ at: 'research', task: task.id, ms: Date.now() - started, error: String(e.message).slice(0, 300) }));
      const message = 'The research stopped because of an error. What was already found is kept; ask me to try again.';
      if (await close({ status: 'failed', error: message })) await store.emit(userId, conversationId, task.id, 'failed', { message });
    }
  } finally {
    clearInterval(beat);
    running.delete(task.id);
    // a cancelled task that was running ends here
    await owned().update({ status: 'cancelled', lease_token: null }).eq('id', task.id).eq('status', 'running').eq('lease_token', task.lease_token);
  }
}

const concurrency = () => Number(process.env.BRAIN_CONCURRENCY) || 3;

// Claims as many queued tasks as there are free slots. Resolves when those it started have finished.
async function tick() {
  const admin = store.admin();
  await reclaim(admin);
  const started = [];
  while (running.size < concurrency()) {
    const task = await claim(admin);
    if (!task) break;
    started.push(execute(admin, task));
  }
  await Promise.all(started);
  return started.length;
}

let timer = null;
function start(ms = 2000) {
  if (timer) return;
  timer = setInterval(() => tick().catch((e) => console.warn('research runner:', e.message)), ms);
  if (timer.unref) timer.unref();
}
function stop() { if (timer) clearInterval(timer); timer = null; }
const shouldRunInline = () => inline() && (config.devMode || (config.supabaseConfigured && !!config.serviceRoleKey));

module.exports = { enqueue, cancel, cancelLive, tick, start, stop, setRunner, shouldRunInline };
