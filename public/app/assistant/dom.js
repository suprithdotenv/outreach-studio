// Tiny DOM helpers. Everything is built with createElement/textContent, so server and web text can never become markup.
export const $ = (id) => document.getElementById(id);

export function h(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'value') node.value = v;
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false && c !== '') node.append(c);
  return node;
}

const PATHS = {
  mic: 'M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3',
  send: 'M12 19V5M5 12l7-7 7 7',
  attach: 'M20 11l-8.5 8.5a5 5 0 0 1-7-7L13 4a3.3 3.3 0 0 1 4.7 4.7l-8.500 8.500a1.7 1.7 0 0 1-2.400-2.400L14.500 7',
  close: 'M6 6l12 12M18 6L6 18',
  menu: 'M4 7h16M4 12h16M4 17h16',
};
export function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('class', 'ico');
  const p = document.createElementNS(NS, 'path'); p.setAttribute('d', PATHS[name]);
  svg.append(p);
  return svg;
}

// Only https:, mailto: and tel: links are ever rendered. Returns null for anything else.
export function safeUrl(value, protocols = ['https:']) {
  try { const u = new URL(String(value)); return protocols.includes(u.protocol) ? u.href : null; } catch (e) { return null; }
}
export const hostOf = (value) => { try { return new URL(value).hostname.replace(/^www\./, ''); } catch (e) { return String(value || ''); } };
export function extLink(url, text) {
  const href = safeUrl(url);
  return href ? h('a', { href, target: '_blank', rel: 'noopener noreferrer', text: text || hostOf(href) }) : h('span', { class: 'muted', text: String(url || '') });
}
export const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) => (+c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (+c / 4)))).toString(16)));
export const sentenceCase = (s) => { const t = String(s || '').replace(/_/g, ' '); return t.charAt(0).toUpperCase() + t.slice(1); };

// Destructive actions need a second tap. The armed state falls away if the person does something else.
export function confirmButton(label, confirmLabel, cls, run, attrs = {}) {
  let armed = false;
  const button = h('button', {
    type: 'button', class: cls, text: label, 'data-key': label, ...attrs,
    onclick: () => {
      if (!armed) { armed = true; button.textContent = confirmLabel; return; }
      armed = false; button.textContent = label; run(button);
    },
    onblur: () => { armed = false; button.textContent = label; },
  });
  return button;
}

// Rerendering replaces nodes; put the keyboard focus back on the equivalent control.
const focusKey = (el) => (el.id ? `#${el.id}` : `${el.tagName}|${el.getAttribute('data-key') || el.getAttribute('href') || el.textContent}`);
export function keepFocus(container, render) {
  const active = document.activeElement;
  if (!active || active === document.body || !container.contains(active)) { render(); return; }
  const key = focusKey(active);
  render();
  if (document.activeElement === active && container.contains(active)) return;
  const match = [...container.querySelectorAll('button, a, input, textarea, summary, [tabindex]')].find((el) => focusKey(el) === key && !el.disabled);
  if (match) match.focus({ preventScroll: true });
}
