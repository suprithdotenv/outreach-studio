// Voice-first assistant API. See docs/brain/DESIGN.md for the contract.
const express = require('express');
const { HttpError, wrap, must } = require('../http');
const { requireUuid } = require('../validate');
const { adminDb } = require('../admin');
const model = require('../brain/model');
const store = require('../brain/store');
const tasks = require('../brain/tasks');
const conversations = require('../brain/conversation');

const router = express.Router();
const TURN_STALE_MS = 3 * 60 * 1000;
const STREAM_MS = Number(process.env.BRAIN_STREAM_MS) || 25000;

const own = async (req, id) => {
  const c = must(await req.db.from('brain_conversations').select('*').eq('id', requireUuid(id, 'id')).eq('user_id', req.user.id).maybeSingle());
  if (!c) throw new HttpError(404, 'Conversation not found');
  return c;
};

function sse(res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  return (event, data) => { if (!res.writableEnded && !res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
}

router.get('/status', wrap(async (req, res) => {
  const provider = model.provider();
  const reason = !provider ? 'No AI model is connected. Set ANTHROPIC_API_KEY on the server (or LLM_PROVIDER=claude-cli for local development).'
    : !adminDb() ? 'The server needs SUPABASE_SERVICE_ROLE_KEY to run the assistant.'
      : provider === 'ollama' ? await model.localProblem() : null;
  res.json({ connected: !reason, provider, reason });
}));

router.get('/conversations', wrap(async (req, res) => {
  const list = must(await req.db.from('brain_conversations').select('id,title,updated_at').eq('user_id', req.user.id).order('updated_at', { ascending: false }).limit(50));
  res.json(list.map((c) => ({ id: c.id, title: c.title, updated_at: c.updated_at })));
}));
router.post('/conversations', wrap(async (req, res) => {
  // reuse an empty one so reloads do not pile up blank conversations
  const empty = must(await req.db.from('brain_conversations').select('id').eq('user_id', req.user.id).eq('title', 'New conversation').order('created_at', { ascending: false }).limit(1));
  if (empty.length && !must(await req.db.from('brain_messages').select('id').eq('conversation_id', empty[0].id).eq('user_id', req.user.id).limit(1)).length) return res.status(200).json({ id: empty[0].id });
  const c = must(await store.admin().from('brain_conversations').insert({ user_id: req.user.id }).select().single());
  res.status(201).json({ id: c.id });
}));

router.get('/conversations/:id', wrap(async (req, res) => {
  const c = await own(req, req.params.id);
  const uid = req.user.id;
  // read the cursor first: anything written after it is replayed by the stream (clients key findings by id)
  const last = must(await req.db.from('brain_events').select('n').eq('conversation_id', c.id).eq('user_id', uid).order('n', { ascending: false }).limit(1));
  const messages = must(await req.db.from('brain_messages').select('*').eq('conversation_id', c.id).eq('user_id', uid).order('seq', { ascending: true }).limit(500));
  const ranked = await store.rankedFindings(req.db, uid, c);
  res.json({
    conversation: { id: c.id, title: c.title, objective: c.objective, event_id: c.event_id },
    messages: messages.map((m) => ({ id: m.id, role: m.role, text: m.text, created_at: m.created_at })),
    findings: ranked,
    drafts: await store.drafts(req.db, uid, ranked),
    task: store.taskView(await store.latestTask(req.db, uid, c.id)),
    cursor: last[0] ? Number(last[0].n) : 0,
  });
}));

router.delete('/conversations/:id', wrap(async (req, res) => {
  const c = await own(req, req.params.id);
  if (adminDb()) await tasks.cancelLive(req.user.id, c.id);
  must(await store.admin().from('brain_conversations').delete().eq('id', c.id).eq('user_id', req.user.id));
  res.json({ ok: true });
}));

router.post('/conversations/:id/turn', wrap(async (req, res) => {
  const text = typeof req.body.text === 'string' ? req.body.text.trim() : '';
  if (!text || text.length > 2000) throw new HttpError(400, 'text must be 1-2000 characters');
  const turnId = typeof req.body.turn_id === 'string' ? req.body.turn_id.slice(0, 64) : null;
  if (!model.provider() || !adminDb()) throw new HttpError(503, 'The assistant is not connected to an AI model');
  const c = await own(req, req.params.id);
  if (turnId && must(await req.db.from('brain_messages').select('id').eq('conversation_id', c.id).eq('user_id', req.user.id).eq('turn_id', turnId).limit(1)).length) throw new HttpError(409, 'That message was already received');

  const token = store.randomUUID();
  const lease = () => store.admin().from('brain_conversations').update({ turn_token: token, turn_started_at: new Date().toISOString() }).eq('id', c.id).eq('user_id', req.user.id);
  let got = must(await lease().is('turn_token', null).select());
  if (!got.length) got = must(await lease().lt('turn_started_at', new Date(Date.now() - TURN_STALE_MS).toISOString()).select());
  if (!got.length) throw new HttpError(409, 'Still finishing the last reply');
  const release = () => store.admin().from('brain_conversations').update({ turn_token: null }).eq('id', c.id).eq('user_id', req.user.id).eq('turn_token', token);

  try {
    if (!(await store.reserve(req.user.id, 'turn'))) throw new HttpError(429, "Today's conversation limit is used up. It resets tomorrow.");
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    const send = sse(res);
    const started = Date.now();
    try {
      const said = await conversations.turn(req, got[0], text, { turnId, signal: ac.signal, send });
      send('done', { text: said });
    } catch (e) {
      if (!ac.signal.aborted) { console.warn('assistant turn failed:', e.message); send('error', { message: 'I could not finish that reply. Please try again.' }); }
    }
    console.log(JSON.stringify({ at: 'turn', ms: Date.now() - started, aborted: ac.signal.aborted }));
    res.end();
  } finally {
    await release();
  }
}));

// Replays task events after a cursor, then follows them for a short while. Reading from the database means it works
// with a separate worker process and survives refreshes.
router.get('/conversations/:id/stream', wrap(async (req, res) => {
  const c = await own(req, req.params.id);
  let cursor = Math.max(0, parseInt(req.query.after, 10) || 0);
  const send = sse(res);
  let closed = false;
  res.on('close', () => { closed = true; });
  const until = Date.now() + STREAM_MS;
  let active = false;
  try {
    for (;;) {
      const t = await store.latestTask(req.db, req.user.id, c.id);
      active = !!t && !t.cancel_requested_at && ['queued', 'running'].includes(t.status);
      // read events after the status, so the final events of a task that just ended are not missed
      const events = must(await req.db.from('brain_events').select('*').eq('conversation_id', c.id).eq('user_id', req.user.id).gt('n', cursor).order('n', { ascending: true }).limit(200));
      for (const e of events) { cursor = Number(e.n); send('event', { n: cursor, type: e.type, payload: e.payload, task_id: e.task_id }); }
      if (closed || !active || Date.now() > until) break;
      await new Promise((r) => setTimeout(r, 600));
    }
    send('end', { cursor, active });
  } catch (e) { console.warn('event stream failed:', e.message); }
  res.end();
}));

router.post('/tasks/:id/cancel', wrap(async (req, res) => {
  res.json({ task: store.taskView(await tasks.cancel(req.user.id, requireUuid(req.params.id, 'id'))) });
}));

router.post('/findings/:id/dismiss', wrap(async (req, res) => {
  const out = must(await store.admin().from('brain_findings').update({ dismissed: true }).eq('id', requireUuid(req.params.id, 'id')).eq('user_id', req.user.id).select());
  if (!out.length) throw new HttpError(404, 'Not found');
  res.json({ ok: true });
}));

router.get('/memories', wrap(async (req, res) => {
  const m = must(await req.db.from('brain_memories').select('*').eq('user_id', req.user.id).order('created_at', { ascending: false }));
  res.json(m.map((x) => ({ id: x.id, text: x.text, created_at: x.created_at })));
}));
router.put('/memories/:id', wrap(async (req, res) => {
  const text = typeof req.body.text === 'string' ? req.body.text.trim() : '';
  if (!text || text.length > 300 || conversations.SENSITIVE.test(text)) throw new HttpError(400, 'Use 1-300 characters and no sensitive details');
  const out = must(await req.db.from('brain_memories').update({ text, source: 'edited', updated_at: new Date().toISOString() }).eq('id', requireUuid(req.params.id, 'id')).eq('user_id', req.user.id).select());
  if (!out.length) throw new HttpError(404, 'Not found');
  res.json({ id: out[0].id, text: out[0].text, created_at: out[0].created_at });
}));
router.delete('/memories/:id', wrap(async (req, res) => {
  must(await req.db.from('brain_memories').delete().eq('id', requireUuid(req.params.id, 'id')).eq('user_id', req.user.id));
  res.json({ ok: true });
}));
router.delete('/memories', wrap(async (req, res) => {
  must(await req.db.from('brain_memories').delete().eq('user_id', req.user.id));
  res.json({ ok: true });
}));

module.exports = router;
