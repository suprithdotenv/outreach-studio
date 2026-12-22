// The voice-first assistant: one conversation, a live view of real research events, findings and approval cards.
import { api, getConfig, currentUser, toLogin } from '../api.js';
import { $, h, icon, uuid, sentenceCase, hostOf } from './dom.js';
import { openStream, readSSE, watchTask } from './stream.js';
import { canListen, canSpeak, listen, createSpeaker } from './voice.js';
import { createOrb } from './orb.js';
import { createLocalVoice } from './local-voice.js';
import { createFindings } from './findings.js';
import { createDrafts } from './drafts.js';
import { wireDialogs, openDialog, createHistory, createMemory, createImport } from './drawers.js';

const CONVERSATION_KEY = 'rw-conversation', SPEAK_KEY = 'rw-speak', NOTICE_KEY = 'rw-voice-notice', DRAFT_KEY = 'rw-input';
const EXAMPLES = [
  'I\'m organising a college hackathon with very little funding. Find companies that could help with cloud credits, prizes or sponsorship.',
  'I run a small bakery and want nearby offices to order catering from us.',
  'Our NGO needs volunteers and donated supplies for a weekend school drive. Who could help?',
];
// "Stop" only silences the reply. Cancelling research takes words that name the research.
const HUSH_RE = /^(please |ok(ay)? |hey )?(stop|cancel|quiet|be quiet|shut up|stop talking|stop speaking|stop it|stop that|stop reply)( now| please)*[.!]?$/i;
const STOP_RESEARCH_RE = /^(please |ok(ay)? |hey )?(stop|cancel|halt|end)( the| this| that| my)? (research|researching|search|searching)( now| please)*[.!]?$/i;
const SPEAK_MODES = { talk: 'when I talk', always: 'always', off: 'off' };

const input = $('input'), stage = $('stage'), transcript = $('transcript'), scroller = $('scroll');
const narrow = window.matchMedia('(max-width: 899px)');
const compact = window.matchMedia('(max-height: 700px)'); // keep in step with voice.css

const state = {
  conversationId: null, epoch: 0, connected: null, reason: '', starting: true,
  turn: null, // { controller, speak }
  failed: null, // the last message that did not get a reply, so retrying reuses its bubble
  lastVoice: false, lastActivity: '',
  rec: null, recPhase: null, // 'requesting' | 'listening'
  pending: null, // transcript waiting out the Undo window
  handsFree: false, silentSince: 0,
  speakMode: SPEAK_MODES[localStorage.getItem(SPEAK_KEY)] ? localStorage.getItem(SPEAK_KEY) : 'talk',
  task: null, watcher: null, cursor: 0, lost: false, log: [],
  micError: '',
};

const orb = createOrb($('orb-canvas'));
let local = null; // the on-device voice service, when this server is configured for it
let speaker = createSpeaker({ onChange: (on) => { update(); if (!on) resumeHandsFree(); }, onPulse: () => orb.pulse() });
const findings = createFindings($('findings'), {
  draft: (f) => { if ($('sheet').open) $('sheet').close(); submit(`Draft an outreach email to ${f.name}.`); },
  dismiss: async (f) => { try { await api.post(`/brain/findings/${f.id}/dismiss`); findings.dismiss(f.id); } catch (e) { banner('dismiss', e.message); } },
  changed: () => placeFindings(),
});
const drafts = createDrafts(transcript);

// ---------- banners and announcements ----------
const banners = new Map();
function banner(key, text, actions = [], kind = 'error') {
  unbanner(key);
  if (!text) return;
  const node = h('div', { class: `banner ${kind}`, role: kind === 'error' ? 'alert' : 'status' }, h('p', { text }),
    actions.map((a) => h('button', { type: 'button', class: 'btn small', text: a.label, onclick: () => { unbanner(key); a.run(); } })),
    h('button', { type: 'button', class: 'icon-btn small', 'aria-label': 'Dismiss notice', onclick: () => unbanner(key) }, icon('close')));
  if (actions.length) node.classList.add('has-actions');
  banners.set(key, node);
  placeBanners();
  $('banners').append(node);
  if (compact.matches && stage.classList.contains('active')) follow(true);
}
// On short screens the banners scroll with the conversation instead of squeezing it.
function placeBanners() {
  const box = $('banners');
  const inScroll = compact.matches && stage.classList.contains('active');
  const home = inScroll ? scroller.querySelector('.column') : document.querySelector('.dock .column');
  if (box.parentNode === home) return;
  if (inScroll) home.append(box); else home.insertBefore(box, $('activity'));
}
function unbanner(key) { const n = banners.get(key); if (n) { n.remove(); banners.delete(key); } }
function announce(text) { $('announce').textContent = text; }
const speaksFor = (voice) => (local ? local.active : canSpeak) && (state.speakMode === 'always' || (state.speakMode === 'talk' && voice));

// ---------- derived UI state ----------
const researching = () => state.task && (state.task.status === 'queued' || state.task.status === 'running');
function voiceState() {
  if (!navigator.onLine) return ['offline', 'Offline. Your draft is kept.'];
  if (state.starting) return ['idle', 'Starting'];
  if (state.connected === false) return ['error', 'Not connected'];
  if (local && local.active) {
    if (local.speaking || local.state === 'speaking') return ['speaking', 'Speaking. Just talk to interrupt.'];
    if (state.turn || local.state === 'thinking') return ['thinking', 'Thinking.'];
    if (local.state === 'listening') return ['listening', 'Listening.'];
    return ['idle', local.wake ? 'Say “Hey Reachwise”' : 'Go ahead, I\'m listening.'];
  }
  if (state.recPhase === 'requesting') return ['requesting', 'Asking for the microphone'];
  if (state.recPhase === 'listening') return ['listening', 'Listening. Tap to finish.'];
  if (speaker.speaking) return ['speaking', 'Speaking. Tap to interrupt.'];
  if (state.turn) return ['thinking', 'Thinking. Tap to interrupt.'];
  if (state.micError) return ['error', state.micError];
  return ['idle', local ? 'Tap to start talking. Audio stays on this computer.' : canListen ? 'Tap to talk' : 'Voice input is not supported in this browser. Type instead.'];
}
function update() {
  const [name, label] = voiceState();
  orb.set(name);
  $('orb-wrap').dataset.state = name;
  if (local && local.active && (state.connected === false || !navigator.onLine)) queueMicrotask(() => local.stop()); // no open mic while nothing can answer
  stage.classList.toggle('live', !!(local && local.active)); // a spoken conversation puts the orb centre stage
  const short = compact.matches ? label.split('. ')[0] : label;
  if ($('state-label').textContent !== short) $('state-label').textContent = short;
  const listening = !!state.recPhase || !!(local && local.active);
  const disabled = state.connected === false;
  input.disabled = disabled;
  $('send').disabled = disabled || state.starting || !input.value.trim();
  $('mic').disabled = disabled || !(local || canListen);
  $('mic').setAttribute('aria-pressed', String(listening));
  $('mic').setAttribute('aria-label', listening ? 'Stop listening' : 'Talk');
  $('orb').setAttribute('aria-label', listening ? 'Stop listening' : state.turn || speaker.speaking ? 'Interrupt and talk' : 'Talk');
  $('stop-reply').hidden = !(state.turn || speaker.speaking);
  $('stop-research').hidden = !researching();
  updateResearch();
}
function updateResearch() {
  const label = $('research-label');
  const active = researching();
  $('orb-wrap').classList.toggle('researching', !!active);
  label.hidden = !active;
  $('activity').classList.toggle('folded', compact.matches && !!active);
  if (!active) return;
  const waited = state.task.created_at ? Date.now() - new Date(state.task.created_at).getTime() : 0;
  const text = state.lost ? 'Research: reconnecting' : state.task.status === 'queued' ? (waited > 10000 ? 'Queued, not started yet' : 'Research queued') : 'Researching';
  // Short screens have no room for the activity strip, so its latest line joins the status.
  const line = compact.matches && state.lastActivity ? `${text} · ${state.lastActivity}` : text;
  if (label.textContent !== line) label.textContent = line;
}
setInterval(updateResearch, 2000);

function setActive(on) {
  stage.classList.toggle('empty', !on);
  stage.classList.toggle('active', on);
  placeBanners();
}
function follow(force) {
  const near = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 140;
  if (force || near) requestAnimationFrame(() => { scroller.scrollTop = scroller.scrollHeight; });
}

// ---------- transcript ----------
function addMessage(role, text = '') {
  const body = h('div', { class: 'text', text });
  const li = h('li', { class: `msg ${role}` }, h('span', { class: 'sr', text: role === 'user' ? 'You said: ' : 'Reachwise: ' }), body);
  transcript.append(li);
  setActive(true);
  return { li, body };
}
function addNote(text, extra) {
  const li = h('li', { class: 'note' }, h('p', { text }), extra);
  transcript.append(li);
  setActive(true);
  follow();
  return li;
}
const clean = (t) => String(t || '').replace(/\*\*(.+?)\*\*/g, '$1');

// ---------- objective, memory ----------
function showObjective(o) {
  const box = $('objective');
  box.hidden = !(o && o.goal);
  if (box.hidden) return;
  const chips = [
    o.city, ...(o.constraints || []),
    ...(o.priority && o.priority.length ? [`Most wanted: ${o.priority.map((p) => p.replace('_', ' ')).join(', then ')}`] : []),
    ...(o.exclude || []).map((x) => `Not: ${x}`),
    ...(o.assumptions || []).map((x) => `${x} (assumed)`),
  ].filter(Boolean);
  box.replaceChildren(h('p', {}, h('span', { class: 'muted', text: 'Goal ' }), o.goal),
    chips.length ? h('p', { class: 'tags' }, chips.map((c) => h('span', { class: 'tag', text: c }))) : '');
}
function showMemory(m) {
  if (!m || !m.text) return;
  const forget = m.id && h('button', { type: 'button', class: 'btn small ghost', text: 'Forget', onclick: async () => { try { await api.del(`/brain/memories/${m.id}`); li.remove(); } catch (e) { banner('memory', e.message); } } });
  const li = addNote(`Remembered: ${m.text}`, forget);
}

// ---------- research events ----------
function logLine(text) {
  if (!text || state.log[state.log.length - 1] === text) return;
  state.log.push(text);
  if (state.log.length > 60) state.log.shift();
  const box = $('activity');
  if (!box.firstChild) {
    box.append(h('details', {}, h('summary', {}, h('span', { id: 'activity-last' })), h('ol', { id: 'activity-log' })));
  }
  box.hidden = false;
  state.lastActivity = text;
  updateResearch();
  $('activity-last').textContent = text;
  $('activity-log').append(h('li', { text }));
  while ($('activity-log').children.length > 60) $('activity-log').firstChild.remove();
}
function clearActivity() { state.lastActivity = ''; state.log = []; $('activity').replaceChildren(); $('activity').hidden = true; }

const summaries = new Set(), failures = new Set();
function showResearchFailure(taskId, message) {
  if (failures.has(taskId)) return;
  failures.add(taskId);
  const retry = h('button', { type: 'button', class: 'btn small', text: 'Try research again', onclick: () => { retry.remove(); submit('Please try the research again.'); } });
  addNote(`Research failed: ${message || 'unknown error'}`, retry);
}
function decorateSummary({ li, body }, result) {
  li.classList.add('summary');
  body.before(h('p', { class: 'kicker', text: 'Research finished' }));
  if (result.gaps && result.gaps.length) li.append(h('div', { class: 'gaps' }, h('p', { class: 'muted', text: 'Not covered' }), h('ul', {}, result.gaps.map((g) => h('li', { text: g })))));
  if (result.stopped && !/^(done|complete|completed|finished)$/i.test(result.stopped)) li.append(h('p', { class: 'muted', text: `Stopped: ${sentenceCase(result.stopped)}` }));
}
function showSummary(taskId, result) {
  if (!result || !result.summary || summaries.has(taskId)) return;
  summaries.add(taskId);
  decorateSummary(addMessage('assistant', clean(result.summary)), result);
  announce('Research finished. ' + result.summary);
  if (speaksFor(state.lastVoice) && !state.recPhase && !state.turn) speaker.say('The research is finished.');
  follow();
}
// Ranking is decided by the server; live events arrive unranked.
async function refreshFindings() {
  const epoch = state.epoch;
  try {
    const data = await api.get(`/brain/conversations/${state.conversationId}`);
    if (epoch === state.epoch) findings.replace(data.findings);
  } catch (e) { /* keep what is on screen */ }
}

function onTaskEvent(ev) {
  const p = ev.payload || {};
  const current = !state.task || !ev.task_id || ev.task_id === state.task.id;
  if (ev.type === 'finding') { findings.upsert(p.finding || p); if (current) logLine(`Found: ${(p.finding || p).name}`); return; }
  if (!current) return;
  const task = state.task || (state.task = { id: ev.task_id, status: 'queued', created_at: new Date().toISOString() });
  switch (ev.type) {
    case 'queued': logLine('Research queued'); break;
    case 'started': task.status = 'running'; logLine('Research started'); break;
    case 'plan': task.status = 'running'; logLine(`Plan: ${(p.directions || []).join('; ')}`); break;
    case 'search': task.status = 'running'; logLine(`Searching: ${p.query}`); break;
    case 'read': task.status = 'running'; logLine(`Reading ${hostOf(p.url)}`); break;
    case 'note': logLine(p.text); break;
    case 'done': task.status = 'done'; task.result = p; logLine('Research finished'); showSummary(task.id, p); refreshFindings(); break;
    case 'failed': task.status = 'failed'; logLine('Research failed'); showResearchFailure(task.id, p.message); break;
    case 'cancelled': task.status = 'cancelled'; logLine('Research stopped'); refreshFindings(); break;
    default: break;
  }
  update();
}

function watch() {
  if (state.watcher || !state.conversationId) return;
  const epoch = state.epoch;
  state.watcher = watchTask(state.conversationId, state.cursor, {
    onEvent: (ev) => { if (epoch === state.epoch) { state.cursor = Math.max(state.cursor, ev.n || 0); onTaskEvent(ev); } },
    onLost: (lost) => { if (epoch === state.epoch && state.lost !== lost) { state.lost = lost; updateResearch(); } },
    onIdle: async (cursor) => {
      if (epoch !== state.epoch) return;
      state.cursor = cursor; state.watcher = null; state.lost = false;
      // The stream says nothing is active; make sure our copy of the task agrees.
      if (researching() && !state.turn) {
        try {
          const data = await api.get(`/brain/conversations/${state.conversationId}`);
          if (epoch !== state.epoch) return;
          findings.replace(data.findings); setTask(data.task);
        } catch (e) { /* keep what we have */ }
      }
      update();
    },
  });
}
function stopWatching() { if (state.watcher) state.watcher.stop(); state.watcher = null; state.lost = false; }

function setTask(task) {
  if (!task) { state.task = null; update(); return; }
  if (!state.task || state.task.id !== task.id) clearActivity();
  state.task = task;
  if (researching()) watch();
  else if (task.status === 'done') showSummary(task.id, task.result);
  else if (task.status === 'failed') showResearchFailure(task.id, task.error);
  update();
}

async function stopResearch() {
  if (!researching()) return;
  const id = state.task.id;
  try {
    const r = await api.post(`/brain/tasks/${id}/cancel`);
    if (state.task && state.task.id === id) { state.task = r.task || { ...state.task, status: 'cancelled' }; logLine('Research stopped'); }
    unbanner('cancel');
  } catch (e) { banner('cancel', `Could not stop the research: ${e.message}`, [{ label: 'Retry', run: stopResearch }]); }
  update();
}

// ---------- turns ----------
function interrupt() {
  speaker.cancel();
  if (state.turn) state.turn.controller.abort();
  state.turn = null;
  update();
}

async function ensureConversation() {
  if (state.conversationId) return state.conversationId;
  const { id } = await api.post('/brain/conversations');
  state.conversationId = id;
  localStorage.setItem(CONVERSATION_KEY, id);
  return id;
}

function markReply(reply, text) {
  reply.li.classList.remove('pending');
  reply.li.append(h('p', { class: 'flag', text }));
}

async function submit(text, { voice = false } = {}) {
  text = String(text || '').trim();
  if (!text || state.starting || state.connected === false) return;
  if (STOP_RESEARCH_RE.test(text) && researching()) { setInput(''); stopReply(); addNote('Stopping the research.'); stopResearch(); return; }
  if (HUSH_RE.test(text) && (state.turn || speaker.speaking || voice)) { setInput(''); stopReply(); return; }
  // Retrying (by button or by sending the same words again) reuses the bubble that is already there.
  const failed = state.failed;
  const retry = failed && failed.text === text ? failed : null;
  if (failed && !retry && !failed.received) failed.user.li.remove();
  state.failed = null;
  if (retry) { voice = retry.voice; if (retry.reply) retry.reply.li.remove(); }
  // A message the server may already hold needs a new id; one that never arrived keeps its id.
  const turnId = retry && !retry.received ? retry.turnId : uuid();
  interrupt();
  ['turn', 'mic'].forEach(unbanner);
  state.micError = '';
  state.lastVoice = voice || state.handsFree;
  const turn = { controller: new AbortController(), speak: speaksFor(state.lastVoice) };
  const epoch = state.epoch;
  const mine = () => epoch === state.epoch;
  if (input.value.trim() === text) setInput('');
  const user = retry && retry.user.li.isConnected ? retry.user : addMessage('user', text);
  user.li.querySelectorAll('.flag').forEach((n) => n.remove());
  if (!navigator.onLine) {
    markReply(user, 'Not sent');
    state.failed = { text, turnId, voice, user, received: false };
    setInput(text);
    offline(() => submit(text));
    return;
  }
  state.turn = turn;
  const reply = addMessage('assistant', '');
  reply.li.classList.add('pending');
  // spoken turns are heard, not read: their text stays in the transcript until it is asked for
  for (const m of [user, reply]) m.li.classList.toggle('spoken', turn.speak && state.lastVoice);
  follow(true);
  update();

  let received = false, streamed = '', finished = false, shownDraft = false;
  // The user's bubble always stays; a half reply is kept and labelled.
  const fail = (message, { retryable = true } = {}) => {
    if (streamed) markReply(reply, 'Incomplete'); else reply.li.remove();
    if (!received) { markReply(user, 'Not sent'); if (!input.value) setInput(text); }
    state.failed = { text, turnId, voice, user, reply: streamed ? reply : null, received };
    banner('turn', message, retryable ? [{ label: 'Retry', run: () => submit(text) }] : []);
  };
  const onEvent = (name, data) => {
    if (!mine() || turn.controller.signal.aborted) return;
    received = true;
    if (name === 'delta') {
      streamed += data.text || '';
      reply.li.classList.remove('pending');
      reply.body.textContent = clean(streamed);
      if (turn.speak) speaker.feed(data.text || '');
      follow();
    } else if (name === 'action') { const note = h('li', { class: 'note' }, h('p', { text: data.label })); transcript.insertBefore(note, reply.li); follow(); }
    else if (name === 'objective') showObjective(data.objective);
    else if (name === 'findings') findings.replace(data.findings);
    else if (name === 'task') setTask(data.task);
    else if (name === 'draft') {
      const count = drafts.size;
      const card = drafts.upsert(data.draft);
      // Drafts arrive one at a time: show the first and leave the rest below it.
      if (card && drafts.size > count && !shownDraft) { shownDraft = true; requestAnimationFrame(() => card.scrollIntoView({ block: 'start' })); }
    } else if (name === 'memory') showMemory(data.memory);
    else if (name === 'done') {
      finished = true;
      const final = data.text || streamed;
      if (!streamed && final && turn.speak) speaker.feed(final);
      reply.body.textContent = clean(final);
      reply.li.classList.remove('pending');
      if (!final) reply.li.remove(); else if (!turn.speak) announce(final);
      speaker.flush();
      if (!shownDraft) follow();
    } else if (name === 'error') { finished = true; speaker.flush(); fail(data.message || 'Something went wrong.'); }
  };

  try {
    const id = await ensureConversation();
    const send = () => openStream('POST', `/brain/conversations/${id}/turn`, { text, turn_id: turnId }, turn.controller.signal);
    let res;
    for (let attempt = 0; !res; attempt++) {
      try { res = await send(); } catch (e) {
        // an interrupted reply may still be closing on the server
        if (e.status !== 409 || /already received/i.test(e.message) || attempt >= 4) throw e;
        await new Promise((r) => setTimeout(r, 600));
        if (turn.controller.signal.aborted) throw e;
      }
    }
    await readSSE(res, onEvent);
    if (mine() && !finished && !turn.controller.signal.aborted) fail('The connection dropped before the reply finished.');
  } catch (e) {
    if (!mine()) return;
    if (!turn.controller.signal.aborted && e.status === 409 && /already received/i.test(e.message)) {
      // An earlier attempt got through: show what the server has instead of sending it twice.
      state.turn = null;
      await openConversation(state.conversationId);
      if (transcript.querySelector('li:last-child.user')) banner('turn', 'Your message arrived, but the reply was lost.', [{ label: 'Ask again', run: () => submit(text) }]);
      return;
    }
    if (!turn.controller.signal.aborted) {
      if (e.status === 503) setConnected(false, e.message);
      if (e.status) fail(e.message, { retryable: e.status !== 429 });
      else fail(navigator.onLine ? 'Could not reach Reachwise. Your message is kept.' : 'You are offline. Your message is kept.');
    }
  }
  if (!mine()) return;
  if (turn.controller.signal.aborted && reply.li.isConnected) {
    if (streamed) markReply(reply, 'Interrupted'); else reply.li.remove();
  }
  if (state.turn === turn) { state.turn = null; update(); resumeHandsFree(); }
}

// Stops the reply (speech and request) without opening the microphone.
function stopReply() {
  if (state.turn) state.turn.speak = false;
  interrupt();
}

function offline(retry) { unbanner('net'); banner('turn', 'You are offline. Your message is kept.', [{ label: 'Retry', run: retry }]); update(); }

// ---------- voice ----------
function showHeard(...nodes) {
  const box = $('heard');
  box.hidden = !nodes.length;
  box.replaceChildren(...nodes);
}
function clearPending(keepText) {
  if (!state.pending) return;
  clearTimeout(state.pending.timer);
  const { text } = state.pending;
  state.pending = null;
  showHeard();
  if (keepText) { setInput(input.value ? `${input.value} ${text}` : text); input.focus(); }
}
function queueTranscript(text) {
  if (HUSH_RE.test(text) || (STOP_RESEARCH_RE.test(text) && researching())) { // a command: act at once
    showHeard();
    submit(text, { voice: true });
    resumeHandsFree();
    return;
  }
  showHeard(h('p', { class: 'final', text }), h('button', { type: 'button', class: 'btn small', text: 'Undo', onclick: () => clearPending(true) }), h('span', { class: 'countdown', 'aria-hidden': 'true' }));
  state.pending = { text, timer: setTimeout(() => { state.pending = null; showHeard(); submit(text, { voice: true }); }, 1500) };
}

function startListening() {
  if (!canListen || state.rec || state.connected === false) return;
  if (!navigator.onLine) { offline(() => startListening()); return; }
  if (!localStorage.getItem(NOTICE_KEY)) {
    banner('notice', 'Your browser\'s maker may process audio to turn it into text. We don\'t store it.',
      [{ label: 'Start listening', run: () => { localStorage.setItem(NOTICE_KEY, '1'); startListening(); } }], 'info');
    return;
  }
  clearPending(true);
  state.micError = '';
  unbanner('mic');
  state.recPhase = 'requesting';
  state.rec = listen({
    onStart: () => { state.recPhase = 'listening'; update(); },
    onText: (t) => { state.silentSince = Date.now(); showHeard(h('p', { class: 'interim', text: t })); orb.pulse(); },
    onLevel: (v) => orb.level(v),
    onEnd: ({ text, error }) => {
      state.rec = null; state.recPhase = null; showHeard();
      if (error === 'not-allowed' || error === 'service-not-allowed') {
        setHandsFree(false); state.micError = 'Microphone blocked';
        banner('mic', 'Microphone is blocked. Allow it in your browser\'s site settings, or type instead.');
      } else if (error === 'audio-capture') { setHandsFree(false); state.micError = 'No microphone found'; banner('mic', 'No microphone was found. You can type instead.'); }
      else if (error === 'network') { setHandsFree(false); banner('mic', 'Speech recognition could not reach its service. You can type instead.', [{ label: 'Retry', run: startListening }]); }
      else if (error === 'language-not-supported' || error === 'start-failed') { setHandsFree(false); banner('mic', 'Voice input could not start. You can type instead.'); }
      else if (error !== 'aborted') {
        if (text) queueTranscript(text);
        else if (state.handsFree) resumeHandsFree();
        else banner('mic', 'I didn\'t hear anything. Tap to try again.', [], 'info');
      }
      update();
    },
  });
  update();
}
function cancelListening() { if (state.rec) state.rec.cancel(); }

function setHandsFree(on) {
  if (state.handsFree === on) return;
  state.handsFree = on; state.silentSince = Date.now();
  for (const b of [$('handsfree'), $('menu-handsfree')]) { b.setAttribute('aria-pressed', String(on)); b.textContent = `Hands-free: ${on ? 'on' : 'off'}`; }
  if (!on) cancelListening(); else resumeHandsFree();
}
let resumeTimer = 0;
function resumeHandsFree() {
  if (!state.handsFree) return;
  clearTimeout(resumeTimer);
  resumeTimer = setTimeout(() => {
    if (!state.handsFree || state.rec || state.turn || state.pending || speaker.speaking || document.hidden) return;
    if (Date.now() - state.silentSince > 30000) { setHandsFree(false); banner('mic', 'Hands-free turned off after 30 seconds of silence.', [], 'info'); return; }
    startListening();
  }, 350);
}

function useLocalVoice(url) {
  local = createLocalVoice({
    url,
    onChange: update,
    onLevel: (v) => orb.level(v),
    onPartial: () => {}, // no live captions: the orb shows that it is listening
    onTranscript: (text) => { orb.pulse(); return submit(text, { voice: true }); },
    onBargeIn: () => { if (state.turn) state.turn.speak = false; interrupt(); },
    onWake: () => announce('Reachwise is listening'),
    onError: (message) => {
      transcript.querySelectorAll('.msg.spoken').forEach((n) => n.classList.remove('spoken')); // never heard: show it
      banner('mic', message); update();
    },
  });
  speaker = local;
  // the browser's hands-free loop and its cloud notice do not apply
  for (const id of ['handsfree', 'menu-handsfree']) $(id).hidden = true;
  const hint = document.querySelector('.toggles .hint');
  if (hint) hint.textContent = 'Tap to start a conversation. Esc ends it.';
  for (const b of [$('wake-mode'), $('menu-wake')]) {
    b.hidden = false;
    b.addEventListener('click', () => {
      local.setWake(!local.wake);
      for (const t of [$('wake-mode'), $('menu-wake')]) { t.setAttribute('aria-pressed', String(local.wake)); t.textContent = `Wake phrase: ${local.wake ? 'on' : 'off'}`; }
      update();
    });
  }
}

// The orb and mic button: finish listening, or interrupt whatever is happening and listen.
function talk() {
  speaker.unlock();
  if (local) {
    if (!local.active) { state.micError = ''; unbanner('mic'); local.start(); }
    else if (state.turn || local.speaking) interrupt();
    else local.stop();
    return;
  }
  if (state.rec) { if (state.handsFree) setHandsFree(false); else state.rec.stop(); return; }
  if (state.turn || speaker.speaking) interrupt();
  if (!canListen) { input.focus(); return; }
  state.silentSince = Date.now();
  startListening();
}

function setSpeakMode(mode) {
  state.speakMode = mode;
  localStorage.setItem(SPEAK_KEY, mode);
  for (const b of [$('speak-mode'), $('menu-speak-mode')]) b.textContent = `Spoken replies: ${SPEAK_MODES[mode]}`;
  if (mode === 'off') speaker.cancel();
}

// ---------- findings placement ----------
let sheetPushed = false;
function placeFindings() {
  const n = findings.count;
  const list = $('findings');
  const home = narrow.matches ? $('sheet-body') : $('panel');
  if (list.parentNode !== home) home.append(list);
  $('panel').hidden = narrow.matches || !n;
  $('findings-pill').hidden = !narrow.matches || !n;
  // Short screens: the pill moves to the header so the dock stays one row.
  const pill = $('findings-pill');
  const slot = compact.matches ? document.querySelector('.bar') : document.querySelector('.dock .column');
  if (pill.parentNode !== slot) slot.insertBefore(pill, compact.matches ? $('open-menu') : $('orb-wrap'));
  $('findings-pill').textContent = `${n} finding${n === 1 ? '' : 's'}`;
  $('panel-count').textContent = n || '';
  $('sheet-title').textContent = `Findings ${n}`;
  if ((!narrow.matches || !n) && $('sheet').open) $('sheet').close();
}
function openSheet() {
  openDialog($('sheet'));
  history.pushState({ rwSheet: true }, '');
  sheetPushed = true;
}
$('sheet').addEventListener('close', () => { if (sheetPushed) { sheetPushed = false; history.back(); } });
window.addEventListener('popstate', () => { sheetPushed = false; if ($('sheet').open) $('sheet').close(); });

// ---------- conversations ----------
function reset() {
  state.epoch++;
  clearPending(false); cancelListening(); interrupt(); stopWatching();
  state.conversationId = null; state.task = null; state.cursor = 0; state.failed = null;
  localStorage.removeItem(CONVERSATION_KEY);
  transcript.replaceChildren(); drafts.clear(); findings.clear(); summaries.clear(); failures.clear(); clearActivity(); showObjective(null);
  ['turn', 'load', 'mic', 'cancel'].forEach(unbanner);
  setActive(false);
  update();
}

async function openConversation(id) {
  reset();
  const epoch = state.epoch;
  let data;
  try { data = await api.get(`/brain/conversations/${id}`); } catch (e) {
    if (epoch !== state.epoch) return;
    if (e.status !== 404) banner('load', 'Could not load your conversation.', [{ label: 'Retry', run: () => openConversation(id) }]);
    return;
  }
  if (epoch !== state.epoch) return;
  state.conversationId = id;
  localStorage.setItem(CONVERSATION_KEY, id);
  state.cursor = data.cursor || 0;
  const done = data.task && data.task.status === 'done' && data.task.result;
  for (const m of data.messages || []) {
    if (!m.text) continue;
    const node = addMessage(m.role === 'user' ? 'user' : 'assistant', m.role === 'user' ? m.text : clean(m.text));
    if (done && m.role !== 'user' && m.text === done.summary && !summaries.has(data.task.id)) { summaries.add(data.task.id); decorateSummary(node, done); }
  }
  showObjective(data.conversation && data.conversation.objective);
  findings.replace(data.findings || []);
  setTask(data.task);
  for (const d of data.drafts || []) drafts.upsert(d);
  if ((data.drafts || []).length) { setActive(true); drafts.refreshAccount(); }
  follow(true);
}

// Another tab may have moved this conversation on. Merge what is new without rebuilding the screen.
let syncing = false;
async function syncConversation() {
  const id = state.conversationId;
  if (!id || state.turn || state.starting || syncing) return;
  const epoch = state.epoch;
  syncing = true;
  try {
    const data = await api.get(`/brain/conversations/${id}`);
    if (epoch !== state.epoch || state.turn) return;
    findings.replace(data.findings || []);
    showObjective(data.conversation && data.conversation.objective);
    setTask(data.task);
    const unmatched = [...transcript.querySelectorAll('.msg')];
    const shown = (li) => li.querySelector('.text').textContent.trim();
    let added = false;
    for (const m of data.messages || []) {
      if (!m.text) continue;
      const role = m.role === 'user' ? 'user' : 'assistant';
      const text = (role === 'user' ? m.text : clean(m.text)).trim();
      let i = unmatched.findIndex((li) => li.classList.contains(role) && shown(li) === text);
      if (i < 0 && role === 'assistant') { // an interrupted reply may be longer on the server than on screen
        i = unmatched.findIndex((li) => li.classList.contains(role) && li.querySelector('.flag') && shown(li) && text.startsWith(shown(li)));
        if (i >= 0) unmatched[i].querySelector('.text').textContent = text;
      }
      if (i >= 0) unmatched.splice(i, 1); else { addMessage(role, text); added = true; }
    }
    const ids = new Set();
    for (const d of data.drafts || []) { ids.add(d.message_id); drafts.upsert(d); }
    drafts.prune(ids);
    if (drafts.size) drafts.refreshAccount();
    if (added) follow();
  } catch (e) {
    if (epoch === state.epoch && e.status === 404) { reset(); banner('load', 'This conversation was deleted.', [], 'info'); }
  } finally { syncing = false; }
}

function setConnected(ok, reason) {
  state.connected = ok; state.reason = reason || '';
  if (ok) unbanner('status');
  else banner('status', `The assistant is not connected. ${reason || ''}`.trim(), [{ label: 'Check again', run: checkStatus }]);
  update();
}
async function checkStatus() {
  try { const s = await api.get('/brain/status'); setConnected(!!s.connected, s.reason); }
  catch (e) { if (e.status === 404 || e.status === 503) setConnected(false, e.status === 503 ? e.message : 'This server does not have the assistant.'); else banner('status', 'Could not reach the server.', [{ label: 'Retry', run: checkStatus }]); }
}

// ---------- input ----------
function grow() {
  input.style.height = 'auto';
  if (input.value) input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
}
function setInput(v) {
  input.value = v;
  sessionStorage.setItem(DRAFT_KEY, v);
  grow();
  $('send').disabled = state.connected === false || !v.trim();
}

function wire() {
  for (const [id, name] of [['open-menu', 'menu'], ['attach', 'attach'], ['mic', 'mic'], ['send', 'send']]) $(id).append(icon(name));
  document.querySelectorAll('[data-close]').forEach((b) => b.append(icon('close')));
  wireDialogs();
  const past = createHistory({ currentId: () => state.conversationId, open: openConversation, fresh: () => { reset(); setInput(''); input.focus(); } });
  const memory = createMemory();
  createImport({ done: (text) => { addNote(text); announce(text); } });
  $('open-history').addEventListener('click', past.show);
  $('open-memory').addEventListener('click', memory.show);
  $('open-menu').addEventListener('click', () => openDialog($('menu')));
  $('menu-history').addEventListener('click', () => { $('menu').close(); past.show(); });
  $('menu-memory').addEventListener('click', () => { $('menu').close(); memory.show(); });
  $('findings-pill').addEventListener('click', openSheet);
  narrow.addEventListener('change', placeFindings);
  compact.addEventListener('change', () => { placeFindings(); placeBanners(); update(); });
  placeFindings();

  $('orb').addEventListener('click', talk);
  $('mic').addEventListener('click', talk);
  $('composer').addEventListener('submit', (e) => { e.preventDefault(); speaker.unlock(); clearPending(false); cancelListening(); submit(input.value); });
  input.addEventListener('input', () => { setInput(input.value); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('composer').requestSubmit(); } });
  $('stop-reply').addEventListener('click', () => { setHandsFree(false); stopReply(); input.focus({ preventScroll: true }); });
  $('stop-research').addEventListener('click', stopResearch);
  for (const b of [$('handsfree'), $('menu-handsfree')]) {
    b.hidden = !canListen;
    b.addEventListener('click', () => { speaker.unlock(); setHandsFree(!state.handsFree); });
  }
  const modes = Object.keys(SPEAK_MODES);
  for (const b of [$('speak-mode'), $('menu-speak-mode')]) { b.hidden = !canSpeak; b.addEventListener('click', () => setSpeakMode(modes[(modes.indexOf(state.speakMode) + 1) % modes.length])); }
  setSpeakMode(state.speakMode);

  for (const toggle of [$('transcript-toggle'), $('menu-transcript')]) {
    toggle.addEventListener('click', () => {
      const on = !stage.classList.contains('show-transcript');
      stage.classList.toggle('show-transcript', on);
      for (const t of [$('transcript-toggle'), $('menu-transcript')]) { t.setAttribute('aria-pressed', String(on)); t.textContent = on ? 'Hide transcript' : 'Show transcript'; }
    });
  }

  $('examples').replaceChildren(...EXAMPLES.map((text) => h('button', { type: 'button', class: 'example', text, onclick: () => { setInput(text); input.focus(); } })));

  let spaceHeld = false;
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (document.querySelector('dialog[open]')) return;
      setHandsFree(false); cancelListening(); clearPending(true); interrupt(); if (local) local.stop();
    } else if (e.code === 'Space' && (document.activeElement === document.body || !document.activeElement) && !document.querySelector('dialog[open]')) {
      e.preventDefault();
      if (!e.repeat && !state.rec && canListen && !local) { spaceHeld = true; talk(); }
    }
  });
  document.addEventListener('keyup', (e) => { if (e.code === 'Space' && spaceHeld) { spaceHeld = false; if (state.rec) state.rec.stop(); } });
  // the local conversation keeps running in a background tab: the person turned it on and it never leaves this computer
  document.addEventListener('visibilitychange', () => { if (document.hidden) { setHandsFree(false); cancelListening(); } else syncConversation(); });
  window.addEventListener('offline', () => { banner('net', 'You are offline. Anything you type is kept.'); update(); });
  window.addEventListener('online', () => { unbanner('net'); if (state.connected !== true) checkStatus(); if (researching()) watch(); update(); });
  window.addEventListener('pagehide', () => { speaker.cancel(); if (local) local.stop(); });
}

async function boot() {
  wire();
  update();
  setInput(sessionStorage.getItem(DRAFT_KEY) || '');
  const config = await getConfig();
  if (config.devMode && !localStorage.getItem('devToken')) localStorage.setItem('devToken', 'dev');
  if (!(await currentUser())) { toLogin(); return; }
  if (config.voiceUrl) useLocalVoice(config.voiceUrl);
  await checkStatus();
  const saved = localStorage.getItem(CONVERSATION_KEY);
  if (saved) await openConversation(saved);
  state.starting = false;
  update();
}
boot().catch((e) => {
  console.error(e);
  state.starting = false;
  banner('load', 'Reachwise could not start.', [{ label: 'Reload', run: () => location.reload() }]);
  update();
});
