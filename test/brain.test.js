// Assistant: API, turn streaming, research tasks, verification and isolation. The model is faked at the SDK boundary;
// no network is used.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { request, app, api, as, AUTH } = require('./helpers');

process.env.ANTHROPIC_API_KEY = 'test-key';
process.env.BRAIN_STREAM_MS = '50';
process.env.BRAIN_HEARTBEAT_MS = '20';
const model = require('../src/brain/model');
const tasks = require('../src/brain/tasks');
const verify = require('../src/brain/verify');
const findings = require('../src/brain/findings');
const research = require('../src/brain/research');

// ---- a fake Messages API stream: each request consumes the next scripted response ----
const script = [];
const requests = [];
model.setClient({ beta: { messages: { stream(params, opts) {
  requests.push(JSON.parse(JSON.stringify(params)));
  const step = script.shift() || { text: 'ok' };
  const em = new EventEmitter();
  em.finalMessage = async () => {
    if (step.hang) await new Promise((resolve, reject) => opts.signal.addEventListener('abort', () => reject(new Error('aborted'))));
    if (step.text) em.emit('text', step.text);
    const content = [...(step.text ? [{ type: 'text', text: step.text }] : []), ...(step.tools || []).map((t, i) => ({ type: 'tool_use', id: `t${requests.length}_${i}`, name: t[0], input: t[1] }))];
    return { content, stop_reason: step.tools ? 'tool_use' : 'end_turn', usage: { output_tokens: 10 } };
  };
  return em;
} } } });

// drafting and safety review go through the older llm module; fake that client too
require('../src/services/llm').setClient({ messages: { create: async ({ system }) => ({ content: [{ type: 'text', text: /compliance reviewer/.test(system) ? '{"issues":[]}' : '{"subject":"Credits","body":"Hello, could you support our student hackathon with credits? Thank you, [Your name]"}' }] }) } });
beforeEach(() => { script.length = 0; });

const events = (body) => body.split('\n\n').filter(Boolean).map((b) => ({ event: /^event: (.*)$/m.exec(b)[1], data: JSON.parse(/^data: (.*)$/m.exec(b)[1]) }));
const say = async (client, id, text, turnId) => {
  const r = await client.post(`/brain/conversations/${id}/turn`, { text, turn_id: turnId }).buffer(true).parse((res, cb) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => cb(null, d)); });
  return { status: r.status, events: r.status === 200 ? events(r.body) : [], body: r.body };
};
const create = async (client = api) => (await client.post('/brain/conversations')).body.id;

const PAGE = '<html><body><h1>Acme Cloud</h1><p>Acme Cloud gives free cloud credits to student hackathons across India.</p><a href="mailto:students@acme.dev">write</a></body></html>';
const raw = (over = {}) => ({ name: 'Acme Cloud', kind: 'programme', offers: ['credits'], what_they_offer: 'Cloud credits', why_relevant: 'Student hackathons', next_step: 'Apply', website: 'https://acme.dev',
  action: { type: 'email', value: 'students@acme.dev' }, email: { address: 'students@acme.dev', url: 'https://acme.dev/students' },
  evidence: [{ claim: 'Gives credits to student hackathons', quote: 'gives free cloud credits to student hackathons across India', url: 'https://acme.dev/students' }], ...over });
const fakePage = async (url) => ({ ok: true, url, html: PAGE.replace("</body>", `<p>${"About our company. ".repeat(20)}</p></body>`) });
const yes = async () => ({ supported: [true], fit: 'yes' });

test('status reports the connection honestly', async () => {
  const r = await api.get('/brain/status');
  assert.deepEqual([r.body.connected, r.body.provider], [true, 'anthropic']);
  process.env.ANTHROPIC_API_KEY = '';
  const off = await api.get('/brain/status');
  assert.equal(off.body.connected, false);
  assert.match(off.body.reason, /No AI model/);
  assert.equal((await say(api, await create(), 'hi')).status, 503);
  process.env.ANTHROPIC_API_KEY = 'test-key';
});

test('the microphone is allowed for this origin only', async () => {
  const r = await request(app).get('/api/health');
  assert.match(r.headers['permissions-policy'], /microphone=\(self\)/);
});

test('a turn sets the objective, queues research and keeps plain-text history', async () => {
  const id = await create();
  script.push({ text: 'On it.', tools: [['set_objective', { goal: 'Sponsors for a hackathon', city: 'Bangalore', priority: ['cash'] }], ['start_research', { directions: ['programmes'] }]] }, { text: 'Searching now.' });
  const r = await say(api, id, 'I am organising a hackathon', 'turn-1');
  const names = r.events.map((e) => e.event);
  for (const n of ['delta', 'objective', 'task', 'done']) assert.ok(names.includes(n), n);
  assert.equal(r.events.at(-1).data.text, 'On it.\n\nSearching now.');
  const state = (await api.get(`/brain/conversations/${id}`)).body;
  assert.equal(state.task.status, 'queued');
  assert.equal(state.conversation.objective.city, 'Bangalore');
  assert.deepEqual(state.messages.map((m) => m.role), ['user', 'assistant']);
  assert.equal((await say(api, id, 'again', 'turn-1')).status, 409, 'same turn id is not run twice');
  script.push({ text: 'Sure.' });
  await say(api, id, 'thanks', 'turn-2');
  const sent = requests.at(-1).messages;
  assert.ok(sent.every((m) => (Array.isArray(m.content) ? m.content.every((b) => b.type === 'text') : typeof m.content === 'string')));
  assert.match(sent.at(-1).content[1].text, /current_state/);
  await api.post(`/brain/tasks/${state.task.id}/cancel`); // leave no queued work for the next test
});

test('research records, verifies, reports and can be followed after the fact', async () => {
  const id = await create();
  script.push({ tools: [['set_objective', { goal: 'Credits for a hackathon' }], ['start_research', {}]] }, { text: 'Looking.' });
  await say(api, id, 'find credits');
  tasks.setRunner((job, hooks) => research.run(job, { ...hooks, check: (f) => findings.check(f, { fetchPage: fakePage, judge: yes }) }));
  script.push({ tools: [['submit_plan', { directions: ['programmes'] }], ['record_finding', raw()], ['finish', { summary: 'One good option.', gaps: ['deadline unknown'], stopped: 'enough' }]] });
  await tasks.tick();
  tasks.setRunner(null);
  const state = (await api.get(`/brain/conversations/${id}`)).body;
  assert.equal(state.task.status, 'done');
  assert.equal(state.findings[0].data.confidence, 'strong');
  assert.equal(state.findings[0].data.action.type, 'email');
  assert.equal(state.messages.at(-1).text, state.task.result.summary);
  assert.match(state.task.result.summary, /confirmed source.*Acme Cloud/, 'the summary is built from checked findings, not from the model text');
  const stream = events((await api.get(`/brain/conversations/${id}/stream?after=0`)).text);
  const types = stream.filter((e) => e.event === 'event').map((e) => e.data.type);
  assert.deepEqual(types.filter((t) => t !== 'finding'), ['queued', 'started', 'plan', 'done']);
  assert.equal(types.filter((t) => t === 'finding').length, 2, 'once unchecked, once checked');
  assert.equal(stream.at(-1).data.active, false);

  // drafting goes through the existing lead, safety and approval pipeline and sends nothing
  script.push({ tools: [['draft_outreach', { finding_ids: [state.findings[0].id] }]] }, { text: 'Drafted.' });
  const r = await say(api, id, 'approach them');
  const draft = r.events.find((e) => e.event === 'draft');
  assert.ok(draft, JSON.stringify(r.events));
  assert.equal(draft.data.draft.approval_status, 'pending');
  assert.equal(draft.data.draft.to, 'students@acme.dev');
  const leads = (await api.get('/leads')).body.filter((l) => l.company === 'Acme Cloud');
  assert.equal(leads.length, 1);
  assert.ok(leads[0].event_id);
  assert.equal((await api.post(`/messages/${draft.data.draft.message_id}/send`)).status, 409, 'unapproved text cannot be sent');
});

test('cancelling stops a running task and nothing overwrites it', async () => {
  const id = await create();
  script.push({ tools: [['set_objective', { goal: 'x goal' }], ['start_research', {}]] }, { text: 'ok' });
  await say(api, id, 'go');
  script.push({ hang: true });
  const running = tasks.tick();
  await new Promise((r) => setTimeout(r, 40));
  const t = (await api.get(`/brain/conversations/${id}`)).body.task;
  assert.equal(t.status, 'running');
  assert.equal((await api.post(`/brain/tasks/${t.id}/cancel`)).body.task.status, 'cancelled');
  await running;
  assert.equal((await api.get(`/brain/conversations/${id}`)).body.task.status, 'cancelled');
});

test('another user sees nothing and cannot act on it', async () => {
  const id = await create();
  script.push({ tools: [['set_objective', { goal: 'private goal' }], ['start_research', {}]] }, { text: 'ok' });
  await say(api, id, 'go');
  const task = (await api.get(`/brain/conversations/${id}`)).body.task;
  const eve = as('eve');
  assert.equal((await eve.get(`/brain/conversations/${id}`)).status, 404);
  assert.equal((await eve.get(`/brain/conversations/${id}/stream?after=0`)).status, 404);
  assert.equal((await say(eve, id, 'hi')).status, 404);
  assert.equal((await eve.del(`/brain/conversations/${id}`)).status, 404);
  assert.equal((await eve.post(`/brain/tasks/${task.id}/cancel`)).status, 404);
  assert.deepEqual((await eve.get('/brain/conversations')).body, []);
  await api.post(`/brain/tasks/${task.id}/cancel`);
});

test('memory: saved from the person, refused when sensitive or after reading web findings, editable', async () => {
  const id = await create();
  script.push({ tools: [['remember', { fact: 'Studies at a college in Mysuru' }], ['remember', { fact: 'bank account 1234 5678 9012' }]] }, { text: 'Noted.' },
    { tools: [['get_findings', {}], ['remember', { fact: 'Loves Acme' }]] }, { text: 'ok' });
  await say(api, id, 'I study in Mysuru');
  await say(api, id, 'what did you find');
  const list = (await api.get('/brain/memories')).body;
  assert.deepEqual(list.map((m) => m.text), ['Studies at a college in Mysuru']);
  assert.equal((await api.put(`/brain/memories/${list[0].id}`, { text: 'Studies in Bengaluru' })).body.text, 'Studies in Bengaluru');
  await api.del(`/brain/memories/${list[0].id}`);
  assert.deepEqual((await api.get('/brain/memories')).body, []);
});

test('verification: what is not on the page is never shown as checked', async () => {
  const f = findings.sanitize(raw({ email: { address: 'ceo@acme.dev', url: 'https://acme.dev/students' }, action: { type: 'email', value: 'ceo@acme.dev' },
    evidence: [{ claim: 'Gives a lakh', quote: 'gives one lakh rupees to every college in the country', url: 'https://acme.dev/students' }] }));
  const out = await findings.check(f, { fetchPage: fakePage, judge: yes });
  assert.equal(out.data.evidence[0].check, 'not_on_page');
  assert.equal(out.data.email.check, 'not_on_page');
  assert.equal(out.data.action.type, 'contact_page', 'an unseen address is not offered');
  assert.equal(out.data.confidence, 'unconfirmed');
  const unsupported = await findings.check(findings.sanitize(raw()), { fetchPage: fakePage, judge: async () => ({ supported: [false] }) });
  assert.equal(unsupported.data.evidence[0].check, 'unsupported');
  assert.equal(findings.sanitize(raw({ evidence: [] })), null);
  assert.equal(findings.sanitize(raw({ email: { address: 'x@gmail.com', url: 'https://acme.dev' } })).data.email, null);
});

test('stated priorities reorder results and exclusions remove them', () => {
  const row = (name, offers) => ({ id: name, name, created_at: '1', data: { offers, confidence: 'strong', what_they_offer: name } });
  const rows = [row('Money Co', ['cash']), row('Cloud Co', ['credits']), row('Beer Co', ['credits'])];
  assert.equal(findings.rank(rows, { priority: ['cash'] })[0].name, 'Money Co');
  assert.deepEqual(findings.rank(rows, { priority: ['credits'], exclude: ['beer'] }).map((f) => f.name), ['Cloud Co', 'Money Co']);
});

test('page fetching refuses private and non-https addresses', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '100.64.0.1', '::1', '::ffff:127.0.0.1', 'fd00::1']) assert.equal(verify.isPublicIp(ip), false, ip);
  for (const url of ['http://example.com', 'https://127.0.0.1/', 'https://[::1]/', 'https://user@example.com', 'https://example.com:8443', 'https://localhost/']) assert.equal((await verify.fetchPage(url)).ok, false, url);
});

test('command lines are hidden from the spoken reply', () => {
  let said = ''; const calls = [];
  const f = model.lineFilter((t) => { said += t; }, (n, i) => calls.push([n, i]));
  for (const c of ['Hello @ there.\n@', '@set_objective {"goal":"x"}\n', '\n\n\n\nBye @@ not a command']) f.push(c);
  f.end();
  assert.deepEqual(calls, [['set_objective', { goal: 'x' }]]);
  assert.equal(said, 'Hello @ there.\n\nBye @@ not a command');
});

test('turn input is validated', async () => {
  const id = await create();
  for (const text of ['', '   ', 'x'.repeat(2001)]) assert.equal((await api.post(`/brain/conversations/${id}/turn`, { text })).status, 400);
  assert.equal((await request(app).get('/api/brain/conversations')).status, 401);
  assert.equal((await request(app).post('/api/brain/conversations/not-a-uuid/turn').set(AUTH).send({ text: 'a' })).status, 400);
});

test('phone numbers and links are offered only when the server has seen them', async () => {
  const act = async (action, html = PAGE) => {
    const page = async (url) => ({ ok: true, url, html: `${html}<p>${'About our company. '.repeat(20)}</p>` });
    return (await findings.check(findings.sanitize(raw({ action, email: undefined })), { fetchPage: page, judge: yes })).data.action;
  };
  assert.equal((await act({ type: 'call', value: '080-26612991' })).type, 'contact_page', 'number that is on no page');
  assert.equal((await act({ type: 'call', value: '080-26612991' }, `${PAGE}<p>Phone: 080 2661 2991</p>`)).type, 'call');
  assert.equal((await act({ type: 'apply', value: 'https://evil.example/login' })).value, 'https://acme.dev/students');
  assert.equal((await act({ type: 'apply', value: 'https://docs.google.com/forms/abc' })).type, 'contact_page', 'unlinked form on a shared host');
  assert.equal((await act({ type: 'apply', value: 'https://docs.google.com/forms/abc' }, `${PAGE}<a href="https://docs.google.com/forms/abc">apply</a>`)).type, 'apply');
  assert.equal((await act({ type: 'apply', value: 'https://acme.dev/apply' })).type, 'apply', 'same site as a confirmed quote');
  const only = async (url) => (url.endsWith('/students') ? { ok: true, url, html: `${PAGE}<p>${'About our company. '.repeat(20)}</p>` } : { ok: false });
  assert.equal((await findings.check(findings.sanitize(raw({ action: { type: 'apply', value: 'https://acme.dev/invented-404' } })), { fetchPage: only, judge: yes })).data.action.type, 'contact_page');
  assert.ok(!verify.pageText(`${'İ'.repeat(50)}<script>var secretsauce = 1</script>ok`).includes('secretsauce'));
  const misfit = await findings.check(findings.sanitize(raw()), { fetchPage: async (url) => ({ ok: true, url, html: `${PAGE}<p>${'x '.repeat(300)}</p>` }), judge: async () => ({ supported: [true], fit: 'no', reason: 'Schools only' }) });
  assert.deepEqual([misfit.data.confidence, misfit.data.fit_note], ['unconfirmed', 'Schools only']);
});

test('hostile markup is processed in linear time', () => {
  for (const bit of ['<!--', '<script ', '<a ', 'mailto:', 'a', '1 ', '<a b="']) {
    const started = Date.now();
    const text = verify.pageText(bit.repeat(Math.ceil(1_000_000 / bit.length)));
    verify.containsEmail(text, 'a@b.co'); verify.containsPhone(text, '080-26612991');
    assert.ok(Date.now() - started < 2000, `${bit}: ${Date.now() - started}ms`);
  }
});

test('stopping research never leaves a finding half-checked', async () => {
  const id = await create();
  script.push({ tools: [['set_objective', { goal: 'stop me' }], ['start_research', {}]] }, { text: 'ok' });
  await say(api, id, 'go');
  tasks.setRunner((job, hooks) => research.run(job, { ...hooks, check: (f, o) => new Promise((resolve, reject) => o.signal.addEventListener('abort', () => reject(new Error('aborted')))) }));
  script.push({ tools: [['record_finding', raw()]] }, { hang: true });
  const running = tasks.tick();
  await new Promise((r) => setTimeout(r, 60));
  const before = (await api.get(`/brain/conversations/${id}`)).body;
  assert.equal(before.findings[0].data.action, null, 'no action while unchecked');
  await api.post(`/brain/tasks/${before.task.id}/cancel`);
  await running;
  tasks.setRunner(null);
  const f = (await api.get(`/brain/conversations/${id}`)).body.findings[0];
  assert.equal(f.data.evidence[0].check, 'unchecked');
  assert.deepEqual([f.data.email, f.data.action.type], [null, 'contact_page']);
});

test('a new person with no settings can approve a draft', async () => {
  const { validateMessage } = require('../src/services/safety');
  const llm = require('../src/services/llm');
  let reviewed = '';
  llm.setClient({ messages: { create: async ({ messages }) => { reviewed = messages[0].content; return { content: [{ type: 'text', text: '{"issues":[]}' }] }; } } });
  assert.equal((await validateMessage({ subject: 'Hi', body: 'Hello,\n\nCould you help?\n\n[Your name]' })).result, 'PASS');
  assert.ok(!reviewed.includes('[Your name]'));
});

test('a compressed page that stalls or is cut off cannot hang the checker', async () => {
  const { PassThrough } = require('stream');
  const zlib = require('zlib');
  const half = zlib.gzipSync('x'.repeat(50000)).subarray(0, 40);
  const res = () => { const r = new PassThrough(); r.headers = { 'content-encoding': 'gzip' }; r.write(half); return r; };
  await assert.rejects(verify.readBody(res(), AbortSignal.timeout(100))); // never ends
  const cut = res(); setTimeout(() => cut.destroy(new Error('socket hang up')), 20);
  await assert.rejects(verify.readBody(cut, AbortSignal.timeout(5000))); // dropped
});
