// UI toolkit: safe HTML templating, toast, modal, drawer, menu, skeletons, command palette, helpers.
// All user-supplied text MUST go through html`` (auto-escapes) or esc(). setHTML() refuses anything that is not a Safe value.
import { esc } from './api.js';
import { icon as rawIcon } from '/js/icons.js';
export { esc };

class Safe { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new Safe(String(s));
const toStr = (v) => (v instanceof Safe ? v.s : Array.isArray(v) ? v.map(toStr).join('') : v == null || v === false ? '' : esc(v));
export function html(strings, ...vals) {
  let out = strings[0];
  vals.forEach((v, i) => { out += toStr(v) + strings[i + 1]; });
  return new Safe(out);
}
export const ic = (name, cls) => new Safe(rawIcon(name, cls));

// Dynamic styling without inline style attributes (CSP style-src 'self'): elements carry data-css="--w:40%;--i:2"
// and we apply the custom properties through the CSSOM, which CSP allows.
export function hydrate(root) {
  root.querySelectorAll('[data-css]').forEach((el) => {
    for (const part of el.dataset.css.split(';')) {
      const k = part.indexOf(':');
      if (k > 0 && part.trim().startsWith('--')) el.style.setProperty(part.slice(0, k).trim(), part.slice(k + 1).trim());
    }
    el.removeAttribute('data-css');
  });
}
export function setHTML(el, safe) {
  if (!(safe instanceof Safe)) throw new Error('setHTML requires html`` output');
  el.innerHTML = safe.s;
  hydrate(el);
  return el;
}
export function el(safe) { const t = document.createElement('template'); t.innerHTML = safe.s; hydrate(t.content); return t.content.firstElementChild; }

export const reduced = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export function on(root, type, sel, fn) {
  root.addEventListener(type, (e) => { const t = e.target.closest ? e.target.closest(sel) : null; if (t && root.contains(t)) fn(e, t); });
}
export const debounce = (fn, ms = 250) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
export const emit = (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail }));

// ---------- formatting ----------
export const fmtDate = (s) => (s ? new Date(s).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');
export const fmtDay = (s) => (s ? new Date(s).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '');
export function ago(s) {
  if (!s) return '';
  const d = (Date.now() - new Date(s).getTime()) / 1000;
  if (d < 0) { const f = -d; return f < 3600 ? `in ${Math.ceil(f / 60)}m` : f < 86400 ? `in ${Math.round(f / 3600)}h` : `in ${Math.round(f / 86400)}d`; }
  if (d < 45) return 'just now';
  if (d < 3600) return `${Math.round(d / 60)}m ago`;
  if (d < 86400) return `${Math.round(d / 3600)}h ago`;
  if (d < 86400 * 30) return `${Math.round(d / 86400)}d ago`;
  return fmtDay(s);
}
export const initials = (n) => String(n || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
const hue = (s) => { let h = 0; for (const c of String(s || '')) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
export const avatar = (name, cls = '') => html`<span class="avatar ${cls}" data-css="--h:${hue(name)}" aria-hidden="true">${initials(name)}</span>`;
export const cap = (s) => { const t = String(s || '').replace(/_/g, ' '); return t.charAt(0).toUpperCase() + t.slice(1); };

const BADGE = {
  ok: ['qualified', 'approved', 'sent', 'pass', 'active', 'completed', 'won', 'delivered'],
  warn: ['pending', 'paused', 'contacted', 'draft', 'queued', 'skipped', 'meeting', 'bounce'],
  danger: ['fail', 'do_not_contact', 'rejected', 'failed', 'bounced', 'lost', 'unsubscribed', 'unqualified', 'complaint', 'stopped'],
  info: ['new', 'replied', 'email', 'linkedin', 'none'],
};
export function badge(text, kind) {
  const t = String(text == null ? '' : text);
  const k = kind || Object.keys(BADGE).find((x) => BADGE[x].includes(t.toLowerCase())) || '';
  const label = t === 'linkedin' ? 'LinkedIn' : cap(t);
  return html`<span class="badge ${k ? 'b-' + k : ''}">${label}</span>`;
}
export const safetyBadge = (r) => (r === 'PASS' ? html`<span class="badge b-ok">${ic('shield', 'icon-sm')} Safety pass</span>` : html`<span class="badge b-danger">${ic('alert', 'icon-sm')} Safety fail</span>`);

export function countUp(node, to, { dur = 900, decimals = 0, suffix = '' } = {}) {
  const fmt = (v) => v.toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) + suffix;
  to = Number(to) || 0;
  if (reduced() || to === 0) { node.textContent = fmt(to); return; }
  const t0 = performance.now();
  const step = (t) => {
    const p = Math.min(1, (t - t0) / dur);
    node.textContent = fmt(to * (1 - Math.pow(1 - p, 3)));
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (e) {
    const ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', '');
    ta.className = 'sr-only'; document.body.appendChild(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
    ta.remove(); return ok;
  }
}
export function downloadText(name, text, type = 'text/csv') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------- toast ----------
let toastHost;
export function toast(msg, kind = 'ok') {
  if (kind === true) kind = 'err';
  if (!toastHost) { toastHost = document.createElement('div'); toastHost.className = 'toasts'; toastHost.setAttribute('role', 'status'); toastHost.setAttribute('aria-live', 'polite'); document.body.appendChild(toastHost); }
  const life = kind === 'err' ? 8000 : 4500;
  const t = el(html`<div class="toast ${kind}" data-css="--life:${life}ms">${ic(kind === 'err' ? 'alert' : kind === 'info' ? 'info' : 'check')}<p>${msg}</p><button type="button" class="btn btn-ghost btn-sm btn-icon" aria-label="Dismiss">${ic('x', 'icon-sm')}</button></div>`);
  const close = () => { t.classList.add('out'); setTimeout(() => t.remove(), 260); };
  t.querySelector('button').addEventListener('click', close);
  toastHost.appendChild(t);
  while (toastHost.children.length > 4) toastHost.firstElementChild.remove();
  setTimeout(close, life);
}

// ---------- action helpers ----------
export async function run(fn, okMsg) {
  try { const r = await fn(); if (okMsg) toast(okMsg); return r; } catch (e) {
    toast(e.message || 'Something went wrong', 'err');
    return undefined;
  }
}
// Disables a button and shows a spinner while an async action runs.
export async function busy(btn, fn, okMsg) {
  if (btn) { btn.setAttribute('aria-busy', 'true'); btn.disabled = true; }
  try { return await run(fn, okMsg); } finally { if (btn && btn.isConnected) { btn.removeAttribute('aria-busy'); btn.disabled = false; } }
}

// ---------- overlay stack (modal, drawer, cmdk share focus trap + Esc) ----------
const stack = [];
const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
document.addEventListener('keydown', (e) => {
  const top = stack[stack.length - 1];
  if (!top) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); top.close(); return; }
  if (e.key !== 'Tab') return;
  const f = [...top.root.querySelectorAll(FOCUSABLE)].filter((x) => x.offsetParent !== null);
  if (!f.length) { e.preventDefault(); return; }
  const first = f[0], last = f[f.length - 1];
  if (e.shiftKey && (document.activeElement === first || !top.root.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}, true);

function layer(root, { onClose, focusSel }) {
  const opener = document.activeElement;
  const l = { root, closed: false };
  l.close = (result) => {
    if (l.closed) return; l.closed = true;
    const i = stack.indexOf(l); if (i >= 0) stack.splice(i, 1);
    root.dispatchEvent(new CustomEvent('layerclose'));
    const done = () => { root.remove(); if (!stack.length) document.body.style.overflow = ''; if (opener && document.contains(opener) && opener.focus) opener.focus(); if (onClose) onClose(result); };
    if (root.classList.contains('drawer') && !reduced()) { root.classList.add('closing'); setTimeout(done, 190); } else done();
  };
  stack.push(l);
  document.body.style.overflow = 'hidden';
  setTimeout(() => { const t = (focusSel && root.querySelector(focusSel)) || root.querySelector('[autofocus],input:not([type=file]),textarea,select') || root.querySelector(FOCUSABLE); if (t) t.focus(); }, 30);
  return l;
}

export function openModal({ title, body, footer, size = '', persistent = false, onClose } = {}) {
  const wrap = el(html`<div class="modal-wrap"><div class="scrim" data-x></div>
    <div class="modal ${size}" role="dialog" aria-modal="true" aria-labelledby="mdl-t"><div class="modal-head"><h2 id="mdl-t">${title}</h2>
    <button type="button" class="btn btn-ghost btn-icon btn-sm" data-x aria-label="Close">${ic('x')}</button></div>
    <div class="modal-body"></div>${footer ? html`<div class="modal-foot"></div>` : ''}</div></div>`);
  wrap.querySelector('.scrim').style.zIndex = '-1';
  const b = wrap.querySelector('.modal-body'); setHTML(b, body);
  const f = wrap.querySelector('.modal-foot'); if (f) setHTML(f, footer);
  document.body.appendChild(wrap);
  const l = layer(wrap, { onClose });
  wrap.addEventListener('click', (e) => { if (e.target.closest('button[data-x]') || (e.target === wrap && !persistent) || (e.target.classList.contains('scrim') && !persistent)) l.close(); });
  return { el: wrap, body: b, foot: f, close: l.close, setBody: (s) => setHTML(b, s), setFoot: (s) => f && setHTML(f, s), setTitle: (t) => { wrap.querySelector('#mdl-t').textContent = t; } };
}
export function confirmDialog(title, message, { confirmText = 'Confirm', danger = false } = {}) {
  return new Promise((resolve) => {
    let decided = false;
    const m = openModal({ title, size: 'sm', body: html`<p class="muted">${message}</p>`, footer: html`<button type="button" class="btn" data-no>Cancel</button><button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-yes>${confirmText}</button>`, onClose: () => { if (!decided) resolve(false); } });
    m.foot.querySelector('[data-yes]').addEventListener('click', () => { decided = true; resolve(true); m.close(); });
    m.foot.querySelector('[data-no]').addEventListener('click', () => m.close());
    m.foot.querySelector(danger ? '[data-no]' : '[data-yes]').focus();
  });
}
export function openDrawer({ title, body, onClose } = {}) {
  const wrap = document.createElement('div');
  wrap.innerHTML = '<div class="scrim" data-x></div><aside class="drawer" role="dialog" aria-modal="true" aria-label="Details"></aside>';
  const scrim = wrap.firstElementChild, drawer = wrap.lastElementChild;
  if (title) drawer.setAttribute('aria-label', title);
  setHTML(drawer, body);
  document.body.append(scrim, drawer);
  const l = layer(drawer, { onClose, focusSel: '[data-x]' });
  const close = () => { scrim.classList.add('closing'); setTimeout(() => scrim.remove(), 200); l.close(); };
  scrim.addEventListener('click', close);
  l.close = ((orig) => (r) => { if (!l.closed) { scrim.classList.add('closing'); setTimeout(() => scrim.remove(), 200); } orig(r); })(l.close);
  drawer.addEventListener('click', (e) => { if (e.target.closest('[data-x]')) l.close(); });
  return { el: drawer, close: l.close, setBody: (s) => setHTML(drawer, s) };
}

// ---------- popover menu ----------
let openMenuEl = null;
export function closeMenu() { if (openMenuEl) { openMenuEl.remove(); openMenuEl = null; } }
export function openMenu(anchor, items, { align = 'left' } = {}) {
  closeMenu();
  const m = el(html`<div class="menu" role="menu">${items.map((it, i) => it.sep ? html`<div class="sep" role="separator"></div>` : it.heading ? html`<div class="menu-label">${it.heading}</div>` : html`<button type="button" role="menuitem" data-i="${i}" class="${it.danger ? 'danger' : ''}" ${it.current ? raw('aria-current="true"') : ''}>${it.icon ? ic(it.icon, 'icon-sm') : ''}<span>${it.label}</span>${it.current ? html`<span class="right">${ic('check', 'icon-sm')}</span>` : ''}</button>`)}</div>`);
  document.body.appendChild(m);
  const r = anchor.getBoundingClientRect(), mr = m.getBoundingClientRect();
  let left = align === 'right' ? r.right - mr.width : r.left;
  left = Math.max(8, Math.min(left, window.innerWidth - mr.width - 8));
  let top = r.bottom + 6; if (top + mr.height > window.innerHeight - 8) top = Math.max(8, r.top - mr.height - 6);
  m.style.left = left + 'px'; m.style.top = top + 'px';
  openMenuEl = m;
  const btns = [...m.querySelectorAll('button')];
  const shut = () => { closeMenu(); document.removeEventListener('pointerdown', away, true); if (anchor.isConnected) anchor.focus(); };
  const away = (e) => { if (!m.contains(e.target)) { closeMenu(); document.removeEventListener('pointerdown', away, true); } };
  setTimeout(() => document.addEventListener('pointerdown', away, true), 0);
  m.addEventListener('click', (e) => { const b = e.target.closest('button[data-i]'); if (!b) return; const it = items[+b.dataset.i]; shut(); if (it.onClick) it.onClick(); });
  m.addEventListener('keydown', (e) => {
    const i = btns.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); btns[(i + 1) % btns.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); btns[(i - 1 + btns.length) % btns.length].focus(); }
    else if (e.key === 'Escape') { e.stopPropagation(); shut(); }
    else if (e.key === 'Tab') { shut(); }
  });
  if (btns[0]) (btns.find((b) => b.hasAttribute('aria-current')) || btns[0]).focus();
}

// ---------- skeleton / empty / banners ----------
export const skelLines = (n = 3) => html`${Array.from({ length: n }, (_, i) => html`<span class="skel skel-line" data-css="--w:${100 - i * 12}%"></span>`)}`;
export const skelCards = (n = 4) => html`<div class="kpi-grid">${Array.from({ length: n }, () => html`<div class="card kpi"><span class="skel skel-line"></span><span class="skel skel-block"></span></div>`)}</div>`;
export const skelTable = (rows = 6) => html`<div class="card card-pad">${Array.from({ length: rows }, () => html`<div class="row gap-3"><span class="skel skel-avatar"></span><span class="skel skel-line grow"></span><span class="skel skel-line grow"></span></div>`)}</div>`;
export function empty({ icon: ico = 'inbox', title, text, actions = [] }) {
  return html`<div class="empty reveal-in"><div class="empty-icon">${ic(ico)}</div><h3>${title}</h3><p>${text}</p>
    ${actions.length ? html`<div class="row-wrap mt-2">${actions.map((a) => a.href ? html`<a class="btn ${a.primary ? 'btn-primary' : ''}" href="${a.href}">${a.label}</a>` : html`<button type="button" class="btn ${a.primary ? 'btn-primary' : ''}" data-act="${a.act}">${a.label}</button>`)}</div>` : ''}</div>`;
}
export const banner = (kind, text, extra = '') => html`<div class="banner ${kind}" role="${kind === 'danger' ? 'alert' : 'status'}">${ic(kind === 'ok' ? 'check' : kind === 'info' ? 'info' : 'alert')}<div class="grow">${text}</div>${extra}</div>`;
export const errorState = (msg, retryAct = 'retry') => empty({ icon: 'alert', title: 'Something went wrong', text: msg, actions: [{ label: 'Try again', act: retryAct, primary: true }] });

// ---------- command palette ----------
let cmdkProvider = { commands: () => [], search: async () => [] };
export const setCmdk = (p) => { cmdkProvider = p; };
export function openCmdk() {
  const wrap = el(html`<div class="cmdk-wrap"><div class="scrim" data-x></div><div class="cmdk" role="dialog" aria-modal="true" aria-label="Command palette">
    <div class="cmdk-input">${ic('search')}<input type="text" role="combobox" aria-expanded="true" aria-controls="cmdk-list" aria-autocomplete="list" placeholder="Search leads or type a command..." aria-label="Search leads or run a command" autocomplete="off" spellcheck="false"><span class="kbd">Esc</span></div>
    <div class="cmdk-list" id="cmdk-list" role="listbox" aria-label="Results"></div>
    <div class="cmdk-foot"><span><span class="kbd">Up</span> <span class="kbd">Down</span> navigate</span><span><span class="kbd">Enter</span> select</span></div></div></div>`);
  wrap.querySelector('.scrim').style.zIndex = '-1';
  document.body.appendChild(wrap);
  const l = layer(wrap, { focusSel: 'input' });
  const input = wrap.querySelector('input'), list = wrap.querySelector('.cmdk-list');
  let items = [], sel = 0, token = 0;
  const draw = () => {
    let last = '';
    setHTML(list, items.length ? html`${items.map((it, i) => html`${it.group !== last && (last = it.group) ? html`<div class="cmdk-group" role="presentation">${it.group}</div>` : ''}<button type="button" class="cmdk-item" role="option" id="cmdk-${i}" data-i="${i}" aria-selected="${String(i === sel)}">${ic(it.icon || 'arrow-right', 'icon-sm')}<span class="truncate">${it.label}</span>${it.hint ? html`<small>${it.hint}</small>` : ''}</button>`)}` : html`<div class="empty"><p>No matches</p></div>`);
    input.setAttribute('aria-activedescendant', items.length ? 'cmdk-' + sel : '');
    const s = list.querySelector('[aria-selected="true"]'); if (s) s.scrollIntoView({ block: 'nearest' });
  };
  const build = async () => {
    const q = input.value.trim().toLowerCase(); const my = ++token;
    const cmds = cmdkProvider.commands().filter((c) => !q || c.label.toLowerCase().includes(q) || (c.keywords || '').includes(q));
    items = cmds; sel = 0; draw();
    if (q.length >= 2) {
      const found = await cmdkProvider.search(q).catch(() => []);
      if (my !== token || l.closed) return;
      items = cmds.concat(found); draw();
    }
  };
  const choose = (i) => { const it = items[i]; if (!it) return; l.close(); setTimeout(() => it.run(), 0); };
  input.addEventListener('input', debounce(build, 180));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); draw(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); draw(); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(sel); }
  });
  list.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) choose(+b.dataset.i); });
  list.addEventListener('mousemove', (e) => { const b = e.target.closest('[data-i]'); if (b && +b.dataset.i !== sel) { sel = +b.dataset.i; draw(); } });
  wrap.querySelector('.scrim').addEventListener('click', () => l.close());
  wrap.addEventListener('click', (e) => { if (e.target === wrap) l.close(); });
  build();
}
