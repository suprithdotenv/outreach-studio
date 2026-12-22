// Fetch wrapper + Supabase session handling. Refresh-token behavior: getSession() refreshes an expired access token,
// and a 401 triggers one forced refresh + retry before sending the user to the sign-in page.
export function esc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

let sbClient = null;
let cfgCache = null;
export async function getConfig() {
  if (!cfgCache) cfgCache = await (await fetch('/api/config')).json();
  return cfgCache;
}
async function getSb() {
  if (sbClient) return sbClient;
  const cfg = await getConfig();
  sbClient = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true } });
  return sbClient;
}
export function toLogin() { location.replace('/auth.html'); }

async function getToken(forceRefresh) {
  const dev = localStorage.getItem('devToken');
  if (dev) return dev;
  const sb = await getSb();
  let { data } = await sb.auth.getSession();
  if (forceRefresh || !data.session) {
    const r = await sb.auth.refreshSession();
    data = r.data || {};
  }
  return data.session ? data.session.access_token : null;
}
export async function currentUser() {
  if (localStorage.getItem('devToken')) return { email: 'dev@local', dev: true };
  const sb = await getSb();
  const { data } = await sb.auth.getSession();
  return data.session ? { email: data.session.user.email } : null;
}
export async function signOut() {
  const dev = localStorage.getItem('devToken');
  localStorage.removeItem('devToken');
  try { if (!dev) await (await getSb()).auth.signOut(); } catch (e) { /* ignore */ }
  toLogin();
}

// Authenticated fetch that returns the raw Response (for streamed replies). Same token and one-refresh retry as apiFull.
export async function apiStream(method, path, body, signal) {
  const send = (token) => fetch('/api' + path, {
    method, signal,
    headers: { Authorization: 'Bearer ' + token, Accept: 'text/event-stream', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let token = await getToken(false);
  if (!token) { toLogin(); throw new Error('Not signed in'); }
  let res = await send(token);
  if (res.status === 401 && !localStorage.getItem('devToken')) {
    token = await getToken(true);
    if (token) res = await send(token);
  }
  if (res.status === 401) { toLogin(); throw new Error('Session expired'); }
  return res;
}

// Returns {data, headers}. Errors carry .status and .data (server body, incl. details.code).
export async function apiFull(method, path, body) {
  const send = (token) => fetch('/api' + path, {
    method,
    headers: { Authorization: 'Bearer ' + token, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let token = await getToken(false);
  if (!token) { toLogin(); throw new Error('Not signed in'); }
  let res = await send(token);
  if (res.status === 401 && !localStorage.getItem('devToken')) {
    token = await getToken(true);
    if (token) res = await send(token);
  }
  if (res.status === 401) { toLogin(); throw new Error('Session expired'); }
  if (res.status === 204) return { data: null, headers: res.headers };
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const d = data.details;
    const err = new Error((Array.isArray(d) ? d.join('; ') : data.error) || 'Request failed');
    err.status = res.status; err.data = data; err.code = d && d.code;
    throw err;
  }
  return { data, headers: res.headers };
}
// Authenticated file download (PDFs): fetches with the bearer token and saves via a temporary link.
export async function downloadFile(path, filename) {
  const token = await getToken(false);
  const r = await fetch('/api' + path, { headers: { Authorization: 'Bearer ' + token } });
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || 'Download failed'); }
  const url = URL.createObjectURL(await r.blob());
  const link = document.createElement('a'); link.href = url; link.download = filename; document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
export async function api(method, path, body) { return (await apiFull(method, path, body)).data; }
api.get = (p) => api('GET', p);
api.post = (p, b) => api('POST', p, b === undefined ? {} : b);
api.put = (p, b) => api('PUT', p, b);
api.patch = (p, b) => api('PATCH', p, b);
api.del = (p) => api('DELETE', p);
export const qs = (o) => {
  const s = Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  return s ? '?' + s : '';
};
