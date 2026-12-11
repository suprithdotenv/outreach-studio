// Fetch wrapper + shared helpers. All user content must pass through esc() before innerHTML.
function esc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Supabase client (persisted session in localStorage; access token auto-refreshed using the refresh token).
let sbClient = null;
async function getSb() {
  if (sbClient) return sbClient;
  const cfg = await (await fetch('/api/config')).json();
  sbClient = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true } });
  return sbClient;
}
function toLogin() { location.replace('/login.html'); }
// Returns a valid access token; getSession() refreshes an expired one. forceRefresh retries after a 401.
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
async function signOut() {
  const dev = localStorage.getItem('devToken');
  localStorage.removeItem('devToken');
  try { if (!dev) await (await getSb()).auth.signOut(); } catch (e) { /* ignore */ }
  toLogin();
}

async function api(method, path, body) {
  const send = (token) => fetch('/api' + path, {
    method,
    headers: { Authorization: 'Bearer ' + token, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let token = await getToken(false);
  if (!token) { toLogin(); throw new Error('Not signed in'); }
  let res = await send(token);
  if (res.status === 401 && !localStorage.getItem('devToken')) {
    token = await getToken(true); // one retry with a refreshed session
    if (token) res = await send(token);
  }
  if (res.status === 401) { toLogin(); throw new Error('Session expired'); }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error((data.details && Array.isArray(data.details) ? data.details.join('; ') : data.error) || 'Request failed');
    err.status = res.status; err.data = data;
    throw err;
  }
  return data;
}
api.get = (p) => api('GET', p);
api.post = (p, b) => api('POST', p, b === undefined ? {} : b);
api.put = (p, b) => api('PUT', p, b);
api.del = (p) => api('DELETE', p);

let toastTimer;
function toast(msg, isError) {
  const t = document.getElementById('toast');
  t.textContent = ''; t.className = 'toast' + (isError ? ' toast-error' : '');
  setTimeout(() => { t.textContent = msg; }, 30); // re-set so screen readers announce repeats
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.textContent = ''; }, isError ? 8000 : 5000);
}

let modalOpener = null;
function openModal(title, bodyHtml) {
  const root = document.getElementById('modal-root');
  modalOpener = document.activeElement;
  root.innerHTML = `<div class="overlay"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
    <div class="modal-head"><h2 id="modal-title">${esc(title)}</h2><button type="button" class="btn btn-ghost" data-close>Close</button></div>
    <div class="form-error" role="alert"></div>
    <div class="modal-body">${bodyHtml}</div></div></div>`;
  root.querySelector('[data-close]').onclick = closeModal;
  root.firstElementChild.onkeydown = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); root.querySelector('[data-close]').click(); return; }
    if (e.key !== 'Tab') return;
    const f = [...root.querySelectorAll('button,input,select,textarea,a[href]')].filter((x) => !x.disabled);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  const first = root.querySelector('.modal-body input:not([type=file]),.modal-body textarea,.modal-body select');
  (first || root.querySelector('[data-close]')).focus();
  return root.querySelector('.modal-body');
}
function closeModal() {
  document.getElementById('modal-root').innerHTML = '';
  if (modalOpener && document.contains(modalOpener)) modalOpener.focus();
  modalOpener = null;
}

const fmtDate = (s) => (s ? new Date(s).toLocaleString() : '');
const badge = (text, kind) => `<span class="badge badge-${esc(kind || text)}">${esc(text === 'linkedin' ? 'LinkedIn' : String(text).replace(/_/g, ' '))}</span>`;

// Run an async action, report failures as a toast.
async function run(fn, okMsg) {
  try { const r = await fn(); if (okMsg) toast(okMsg); return r; } catch (e) {
    toast(e.message, true);
    const fe = document.querySelector('#modal-root .form-error');
    if (fe) fe.textContent = e.message; // inline error when a form dialog is open
    return undefined;
  }
}
