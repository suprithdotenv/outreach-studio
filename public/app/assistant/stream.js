// Server-sent events over fetch (so requests carry the auth header and can be aborted).
import { apiStream } from '../api.js';

export async function readSSE(res, onEvent) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    buffer = buffer.replace(/\r\n/g, '\n');
    let cut;
    while ((cut = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, cut); buffer = buffer.slice(cut + 2);
      let name = 'message'; const data = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) name = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      }
      if (!data.length) continue; // comment or keep-alive
      let parsed; try { parsed = JSON.parse(data.join('\n')); } catch (e) { continue; }
      onEvent(name, parsed);
    }
  }
}

// Opens an SSE response; failures before streaming are JSON {error} and are thrown with .status.
export async function openStream(method, path, body, signal) {
  const res = await apiStream(method, path, body, signal);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const err = new Error(data.error || 'Request failed'); err.status = res.status;
    throw err;
  }
  return res;
}

// Follows a conversation's task events from a cursor, reconnecting with backoff while the task is active.
export function watchTask(conversationId, after, { onEvent, onIdle, onLost }) {
  const controller = new AbortController();
  let cursor = after || 0;
  let delay = 1000;
  const wait = (ms) => new Promise((resolve) => {
    const done = () => { clearTimeout(t); window.removeEventListener('online', done); resolve(); };
    const t = setTimeout(done, ms);
    window.addEventListener('online', done);
    controller.signal.addEventListener('abort', done, { once: true });
  });
  (async () => {
    while (!controller.signal.aborted) {
      let end = null;
      try {
        const res = await openStream('GET', `/brain/conversations/${conversationId}/stream?after=${cursor}`, undefined, controller.signal);
        await readSSE(res, (name, data) => {
          if (name === 'event') { if (data.n > cursor) cursor = data.n; delay = 1000; onLost(false); onEvent(data); }
          else if (name === 'end') { end = data; if (data.cursor > cursor) cursor = data.cursor; }
        });
      } catch (e) {
        if (controller.signal.aborted) return;
        if (e.status === 404) { onIdle(cursor); return; }
      }
      if (controller.signal.aborted) return;
      if (end) {
        onLost(false); delay = 1000;
        if (!end.active) { onIdle(cursor); return; }
        await wait(300);
      } else {
        onLost(true);
        await wait(delay); delay = Math.min(delay * 2, 15000);
      }
    }
  })();
  return { stop: () => controller.abort(), get cursor() { return cursor; } };
}
