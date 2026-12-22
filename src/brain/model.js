// Model providers for the assistant. Two operations:
//   converse(): streams a reply and runs client tools until the model is done.
//   research(): runs a web research loop and reports what actually happens (searches, pages read, findings) through emit().
// 'anthropic' uses the Messages API. 'claude-cli' (local development only) drives the developer's own Claude Code login;
// it has no custom tools, so tool calls travel as "@@name {json}" lines that are parsed out of the stream.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const config = require('../config');

const MODEL = () => process.env.BRAIN_MODEL || 'claude-opus-5-6';
// only this machine: "local" must mean the text does not leave it
const OLLAMA_URL = () => (/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\/?$/.test(process.env.OLLAMA_URL || '') ? process.env.OLLAMA_URL.replace(/\/$/, '') : 'http://127.0.0.1:11434');
// Why the local model cannot answer, or null when it can.
async function localProblem() {
  try {
    const res = await fetch(`${OLLAMA_URL()}/api/tags`, { signal: AbortSignal.timeout(2000) });
    const names = ((await res.json()).models || []).map((m) => m.name);
    return names.some((n) => n === OLLAMA_MODEL() || n === `${OLLAMA_MODEL()}:latest`) ? null : `The local model ${OLLAMA_MODEL()} is not downloaded.`;
  } catch (e) { return 'Ollama is not running on this computer.'; }
}
const OLLAMA_MODEL = () => process.env.OLLAMA_MODEL || 'qwen3.5:4b';
const cloudProvider = () => (config.anthropicKey ? 'anthropic' : process.env.LLM_PROVIDER === 'claude-cli' && !config.isProduction ? 'claude-cli' : null);
// 'ollama' keeps conversation on this machine and is only used when asked for.
const provider = () => (process.env.LLM_PROVIDER === 'ollama' ? 'ollama' : cloudProvider());
// Research needs web search, which a local model does not have. It uses a cloud provider only when one is named.
const researchProvider = () => (provider() !== 'ollama' ? provider() : ['anthropic', 'claude-cli'].includes(process.env.BRAIN_RESEARCH_PROVIDER) ? process.env.BRAIN_RESEARCH_PROVIDER : null);

let client = null;
const anthropic = () => {
  if (!client) { const Anthropic = require('@anthropic-ai/sdk'); client = new Anthropic({ apiKey: config.anthropicKey }); }
  return client;
};
const setClient = (c) => { client = c; }; // tests inject a fake stream

const base = (effort) => ({
  model: MODEL(),
  thinking: { type: 'adaptive' },
  output_config: { effort },
  betas: ['server-side-fallback-2026-07-01'],
  fallbacks: 'default',
});

// Splits streamed text into visible prose and "@@name {json}" command lines.
function lineFilter(onText, onCommand) {
  let line = ''; let passing = false; let newlines = 0;
  // never more than one blank line in a row (block boundaries and hidden command lines would otherwise stack them)
  const emit = (t) => {
    let out = '';
    for (const c of t) { newlines = c === '\n' ? newlines + 1 : 0; if (newlines <= 2) out += c; }
    if (out) onText(out);
  };
  const command = (l) => {
    const m = /^@@(\w+)\s*(\{.*\})?\s*$/.exec(l.trim());
    if (!m) return;
    let input = {};
    try { input = m[2] ? JSON.parse(m[2]) : {}; } catch (e) { return; }
    onCommand(m[1], input);
  };
  return {
    push(chunk) {
      let out = '';
      for (const ch of chunk) {
        if (ch === '\n') {
          if (passing) out += ch; else if (line.startsWith('@@')) command(line); else out += line + ch;
          line = ''; passing = false; continue;
        }
        if (passing) { out += ch; continue; }
        line += ch;
        if (!'@@'.startsWith(line.slice(0, 2))) { out += line; line = ''; passing = true; }
      }
      if (out) emit(out);
    },
    end() { if (line.startsWith('@@')) command(line); else if (line) emit(line); line = ''; passing = false; },
  };
}

// An interrupted turn must not go on to run tools or ask the model again.
const halt = (signal) => { if (signal && signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' }); };

// ---------- claude CLI ----------
function cli({ system, prompt, webTools, effort, signal, onText, onToolUse, timeoutMs }) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'rw-brain-')); // empty directory: no project settings or files
    const tools = webTools ? 'WebSearch,WebFetch' : '';
    const args = ['-p', '--model', MODEL(), '--effort', effort, '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--tools', tools, '--permission-mode', 'dontAsk', '--setting-sources', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence', '--system-prompt', system];
    if (webTools) args.push('--allowedTools', tools, '--disallowedTools', 'WebFetch(domain:localhost)', 'WebFetch(domain:127.0.0.1)');
    const env = {};
    for (const k of ['PATH', 'HOME', 'USER', 'LANG', 'TERM', 'CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME']) if (process.env[k]) env[k] = process.env[k];
    const child = spawn(process.env.CLAUDE_BIN || 'claude', args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = ''; let err = ''; let result = null; let done = false;
    const finish = (e) => {
      if (done) return; done = true;
      clearTimeout(timer); if (signal) signal.removeEventListener('abort', onAbort);
      fs.rm(cwd, { recursive: true, force: true }, () => {});
      if (e) reject(e); else resolve(result);
    };
    const onAbort = () => { child.kill(); finish(Object.assign(new Error('aborted'), { name: 'AbortError' })); };
    const timer = setTimeout(() => { child.kill(); finish(new Error('The model took too long')); }, timeoutMs);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const raw = buf.slice(0, i); buf = buf.slice(i + 1);
        let ev; try { ev = JSON.parse(raw); } catch (e) { continue; }
        try {
          if (ev.type === 'stream_event') {
            const s = ev.event;
            if (s.type === 'content_block_delta' && s.delta.type === 'text_delta') onText(s.delta.text);
            else if (s.type === 'content_block_stop') onText('\n');
          } else if (ev.type === 'assistant' && onToolUse) {
            for (const b of ev.message.content || []) if (b.type === 'tool_use') onToolUse(b.name, b.input || {});
          } else if (ev.type === 'result') result = ev;
        } catch (e) { child.kill(); finish(e); }
      }
    });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => finish(e));
    child.on('close', (code) => finish(code !== 0 || !result || result.is_error ? new Error(`claude CLI failed (${code}): ${(err || (result && result.result) || '').slice(0, 160)}`) : null));
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
  });
}

// Separates the next block of speech from what was already said by exactly one blank line.
const nextBlock = (said, t) => `${'\n'.repeat(Math.max(0, 2 - (/\n*$/.exec(said)[0].length)))}${t.replace(/^\s+/, '')}`;

const toolDocs = (tools) => tools.map((t) => `- ${t.name}: ${t.description}\n  input schema: ${JSON.stringify(t.input_schema)}`).join('\n');

async function converseCli({ system, history, state, tools, runTool, onText, signal }) {
  const sys = `${system}\n\n# Calling tools\nYou have no built-in tools here. To call one of the tools below, write a line containing exactly: @@name {"key":"value"}  (one line, valid JSON, at the start of the line, no code fence). Those lines are hidden from the person. Say anything meant for the person as normal text before the tool lines, then stop and wait for the results. Never invent results.\n${toolDocs(tools)}`;
  const transcript = history.map((m) => `${m.role === 'user' ? 'PERSON' : 'YOU'}: ${m.content}`).join('\n\n');
  let results = '';
  let text = '';
  for (let step = 0; step < 4; step++) {
    const calls = [];
    let spoke = false;
    const filter = lineFilter((t) => {
      if (!spoke && !t.trim()) return;
      const chunk = !spoke && text ? nextBlock(text, t) : t;
      spoke = true; text += chunk; onText(chunk);
    }, (name, input) => calls.push({ name, input }));
    await cli({ system: sys, prompt: `${transcript}\n\n<current_state>\n${state}\n</current_state>${results}\n\nReply to the last thing the person said.`, webTools: false, effort: 'low', signal, onText: (t) => filter.push(t), timeoutMs: 90000 });
    filter.end();
    if (!calls.length) break;
    const out = [];
    for (const c of calls.slice(0, 6)) { halt(signal); out.push(`${c.name} -> ${JSON.stringify(await runTool(c.name, c.input))}`); }
    results += `\n\nYou already said: ${JSON.stringify(text)}\nTool results:\n${out.join('\n')}\nContinue without repeating yourself. If nothing more needs saying, write nothing.`;
  }
  return text.trim();
}

// ---------- Messages API ----------
async function converseApi({ system, history, state, tools, runTool, onText, signal }) {
  const messages = history.map((m, i) => (i === history.length - 1
    ? { role: m.role, content: [{ type: 'text', text: m.content }, { type: 'text', text: `<current_state>\n${state}\n</current_state>` }] }
    : { role: m.role, content: m.content }));
  let text = '';
  for (let step = 0; step < 6; step++) {
    let spoke = false;
    const stream = anthropic().beta.messages.stream({ ...base('low'), max_tokens: 8000, system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }], tools, messages }, { signal });
    stream.on('text', (t) => {
      const chunk = !spoke && text ? nextBlock(text, t) : t;
      spoke = true; text += chunk; onText(chunk);
    });
    const res = await stream.finalMessage();
    if (res.stop_reason === 'refusal') { if (!text) { text = "I can't help with that one."; onText(text); } break; }
    if (res.stop_reason === 'pause_turn') { messages.push({ role: 'assistant', content: res.content }); continue; }
    if (res.stop_reason !== 'tool_use') break;
    messages.push({ role: 'assistant', content: res.content });
    const results = [];
    for (const b of res.content.filter((x) => x.type === 'tool_use')) {
      halt(signal);
      const out = await runTool(b.name, b.input || {});
      results.push({ type: 'tool_result', tool_use_id: b.id, content: JSON.stringify(out), is_error: !!out.error });
    }
    messages.push({ role: 'user', content: results });
  }
  return text.trim();
}

// ---------- Ollama (local) ----------
async function ollamaChat(body, signal, onChunk) {
  const res = await fetch(`${OLLAMA_URL()}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: OLLAMA_MODEL(), think: false, keep_alive: '30m', options: { num_ctx: 8192, temperature: 0.3 }, ...body }), signal });
  if (!res.ok) throw new Error(`The local model is not available (Ollama ${res.status})`);
  let buf = '';
  const decoder = new TextDecoder();
  for await (const part of res.body) {
    buf += decoder.decode(part, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const data = JSON.parse(line);
      if (data.error) throw new Error(`The local model failed: ${String(data.error).slice(0, 160)}`);
      onChunk(data.message || {});
    }
  }
}

// A small model is slow to write tool calls, so it is asked to speak first; otherwise the person waits in silence.
const SPOKEN = '\n\nYour words are spoken aloud. Always begin with one short sentence to the person BEFORE calling any tool. Keep the whole reply to two or three short sentences, with no lists.';

async function converseOllama({ system, history, state, tools, runTool, onText, signal }) {
  const messages = [{ role: 'system', content: system + SPOKEN }, ...history.map((m, i) => ({ role: m.role, content: i === history.length - 1 ? `${m.content}\n\n<current_state>\n${state}\n</current_state>` : m.content }))];
  const defs = tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }));
  let text = '';
  for (let step = 0; step < 4; step++) {
    halt(signal);
    let said = ''; const calls = [];
    await ollamaChat({ messages, tools: defs, stream: true }, signal, (m) => {
      if (m.content && (said || m.content.trim())) {
        const chunk = !said && text ? nextBlock(text, m.content) : m.content;
        said += m.content; text += chunk; onText(chunk);
      }
      if (m.tool_calls) calls.push(...m.tool_calls);
    });
    if (!calls.length) break;
    messages.push({ role: 'assistant', content: said, tool_calls: calls });
    for (const c of calls.slice(0, 6)) {
      halt(signal);
      messages.push({ role: 'tool', tool_name: c.function.name, content: JSON.stringify(await runTool(c.function.name, c.function.arguments || {})) });
    }
  }
  return text.trim();
}

async function researchCli({ system, prompt, commands, signal, emit, timeoutMs }) {
  const sys = `${system}\n\n# Reporting\nReport through single lines of the form @@name {json} at the start of a line, no code fence. Write them as soon as you have the information, not all at the end; you may write other short notes between tool calls, which are ignored.\n${toolDocs(commands)}`;
  const filter = lineFilter(() => {}, (name, input) => emit(name, input));
  await cli({
    system: sys, prompt, webTools: true, effort: 'medium', signal, timeoutMs,
    onText: (t) => filter.push(t),
    onToolUse: (name, input) => { if (name === 'WebSearch') emit('search', { query: input.query }); if (name === 'WebFetch') emit('read', { url: input.url }); },
  });
  filter.end();
}

async function researchApi({ system, prompt, commands, signal, emit, maxSteps = 14 }) {
  const tools = [
    { type: 'web_search_20260318', name: 'web_search', max_uses: 6 },
    { type: 'web_fetch_20260318', name: 'web_fetch', max_uses: 8, max_content_tokens: 12000 },
    ...commands,
  ];
  const messages = [{ role: 'user', content: prompt }];
  let outputTokens = 0;
  for (let step = 0; step < maxSteps && outputTokens < 60000; step++) {
    const stream = anthropic().beta.messages.stream({ ...base('medium'), max_tokens: 16000, system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }], tools, messages }, { signal });
    stream.on('contentBlock', (b) => {
      if (b.type !== 'server_tool_use') return;
      if (b.name === 'web_search' && b.input.query) emit('search', { query: b.input.query });
      if (b.name === 'web_fetch' && b.input.url) emit('read', { url: b.input.url });
    });
    const res = await stream.finalMessage();
    outputTokens += (res.usage && res.usage.output_tokens) || 0;
    if (res.stop_reason === 'refusal') throw new Error('The model declined this research request');
    messages.push({ role: 'assistant', content: res.content });
    if (res.stop_reason === 'pause_turn') continue;
    if (res.stop_reason !== 'tool_use') return;
    let finished = false;
    const results = res.content.filter((x) => x.type === 'tool_use').map((b) => {
      emit(b.name, b.input || {});
      if (b.name === 'finish') finished = true;
      return { type: 'tool_result', tool_use_id: b.id, content: 'recorded' };
    });
    if (finished) return;
    messages.push({ role: 'user', content: results });
  }
}

// One-shot JSON answer, used for the "does this passage support this claim" check.
async function judge(system, user, { signal } = {}) {
  let text = '';
  const use = researchProvider() || provider();
  if (use === 'ollama') await ollamaChat({ messages: [{ role: 'system', content: system }, { role: 'user', content: user }], stream: true, format: 'json' }, signal, (m) => { text += m.content || ''; });
  else if (use === 'claude-cli') await cli({ system, prompt: user, webTools: false, effort: 'low', signal, onText: (t) => { text += t; }, timeoutMs: 60000 });
  else {
    const res = await anthropic().beta.messages.stream({ ...base('low'), max_tokens: 2000, system, messages: [{ role: 'user', content: user }] }, { signal }).finalMessage();
    text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  }
  const m = /\{[\s\S]*\}/.exec(text);
  return m ? JSON.parse(m[0]) : null;
}

const converse = (o) => ({ ollama: converseOllama, 'claude-cli': converseCli, anthropic: converseApi }[provider()] || converseApi)(o);
const research = async (o) => {
  const use = researchProvider();
  if (!use && provider() === 'ollama') throw new Error('Web research is off in local-only mode. Set BRAIN_RESEARCH_PROVIDER to turn it on.');
  return use === 'claude-cli' ? researchCli(o) : researchApi(o);
};

module.exports = { localProblem, provider, researchProvider, converse, research, judge, lineFilter, setClient, MODEL };
