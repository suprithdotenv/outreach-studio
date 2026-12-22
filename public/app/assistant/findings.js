// Findings: compact rows that expand to evidence. Rows are keyed by finding id and only rebuilt when their data changes.
import { h, safeUrl, extLink, hostOf, sentenceCase, confirmButton, keepFocus } from './dom.js';

const CHECKS = { pending: 'Checking', unchecked: 'Not checked', quote_found: 'Quote found on page', not_on_page: 'Not on page', unreachable: 'Couldn\'t open', unsupported: 'Page doesn\'t support this' };
const OFFERS = { cash: 'Cash', credits: 'Credits', prizes: 'Prizes', in_kind: 'In kind', mentorship: 'Mentorship', venue: 'Venue', other: 'Other' };
const CONFIDENCE = { strong: 'Source quote confirmed', partial: 'Partly confirmed', unconfirmed: 'Unconfirmed' };
// The destination is always shown: a model-written label must not hide where a link goes.
const VERBS = { apply: 'Apply', contact_page: 'Contact page', visit: 'Visit' };
const checking = (d) => (d.evidence || []).some((e) => e.check === 'pending') || (d.email && d.email.check === 'pending');
const asRead = () => h('p', { class: 'as-read', text: 'As read by research, not checked' });
const checkChip = (c) => h('span', { class: `check ${c || 'pending'}`, text: CHECKS[c] || CHECKS.pending });

function action(f, onDraft) {
  const a = f.data.action;
  if (!a || checking(f.data)) return null;
  if (a.type === 'email') return h('button', { type: 'button', class: 'btn primary', text: 'Draft an email', onclick: () => onDraft(f) });
  if (a.type === 'call') {
    const number = String(a.value || '').replace(/^tel:/, '').replace(/[^\d+]/g, '');
    return number ? h('a', { class: 'btn primary', href: `tel:${number}`, text: `Call ${number}` }) : null;
  }
  const href = safeUrl(a.value);
  return href ? h('a', { class: 'btn primary', href, target: '_blank', rel: 'noopener noreferrer', text: `${VERBS[a.type] || 'Open'} · ${hostOf(href)}` }) : null;
}

function body(f, handlers) {
  const d = f.data;
  const section = (title, ...content) => h('div', { class: 'f-sec' }, h('h4', { text: title }), ...content);
  const email = d.email && d.email.address ? section('Email',
    h('p', {}, h('span', { text: d.email.address }), ' ', checkChip(d.email.check)),
    h('p', { class: 'muted' }, 'Listed on ', extLink(d.email.url), d.email.domain_match === false ? '. The address domain differs from the site.' : '')) : null;
  return [
    d.why_relevant && section('Why it is relevant', h('p', { text: d.why_relevant }), h('span', { class: 'check inference', text: 'Our inference' })),
    d.found_because && section('How it was discovered', h('p', { text: d.found_because })),
    section('What they offer', d.what_they_offer && h('p', { text: d.what_they_offer }),
      h('p', { class: 'tags' }, (d.offers || []).map((o) => h('span', { class: 'tag', text: OFFERS[o] || sentenceCase(o) })))),
    section('Eligibility', h('p', { text: d.eligibility || 'unknown' }), d.eligibility && asRead()),
    section('Deadline', h('p', { text: d.deadline || 'unknown' }), d.deadline && asRead()),
    section('Evidence', (d.evidence || []).length ? h('ul', { class: 'evidence' }, d.evidence.map((e) => h('li', {},
      h('p', { text: e.claim }),
      e.quote ? h('blockquote', { text: e.quote }) : null,
      h('p', { class: 'src' }, extLink(e.url, hostOf(e.url)), checkChip(e.check))))) : h('p', { class: 'muted', text: 'No evidence recorded.' })),
    email,
    (d.unknowns || []).length ? section('Unknowns', h('ul', {}, d.unknowns.map((u) => h('li', { text: u })))) : null,
    d.next_step && section('Next step', h('p', { text: d.next_step }), h('p', { class: 'as-read', text: 'Suggested by research, not checked' })),
    h('div', { class: 'actions' }, action(f, handlers.draft),
      confirmButton('Dismiss', 'Tap again to dismiss', 'btn ghost', (b) => { b.disabled = true; handlers.dismiss(f); })),
  ].filter(Boolean);
}

export function createFindings(list, handlers) {
  const rows = new Map(); // id -> { li, button, detail, json, finding }
  const dismissed = new Set();

  function upsert(f) {
    if (!f || !f.id || dismissed.has(f.id)) return;
    let row = rows.get(f.id);
    // Live research events carry no rank yet: keep the old position, or add at the end.
    f = { ...f, data: f.data || {}, rank: f.rank || (row ? row.finding.rank : 1000 + rows.size) };
    const json = JSON.stringify(f);
    if (row && row.json === json) return;
    if (!row) {
      const detail = h('div', { class: 'f-body', id: `finding-${f.id}`, hidden: true });
      const button = h('button', { type: 'button', class: 'f-head', 'aria-expanded': 'false', 'aria-controls': `finding-${f.id}` });
      row = { li: h('li', { class: 'finding' }, button, detail), button, detail };
      button.addEventListener('click', () => {
        const open = detail.hidden;
        detail.hidden = !open; button.setAttribute('aria-expanded', String(open));
      });
      rows.set(f.id, row);
      list.append(row.li);
    }
    row.json = json; row.finding = f;
    const d = f.data;
    row.button.replaceChildren(
      h('span', { class: 'f-name', text: f.name }),
      h('span', { class: 'f-meta', text: [(d.offers || []).map((o) => OFFERS[o] || o).join(', ') || sentenceCase(d.kind), d.deadline ? `Deadline ${d.deadline} (not checked)` : 'Deadline unknown'].filter(Boolean).join(' · ') }),
      h('span', { class: `f-conf ${checking(d) ? 'pending' : d.confidence || 'unconfirmed'}`, text: checking(d) ? 'Checking' : CONFIDENCE[d.confidence] || CONFIDENCE.unconfirmed }),
      ...(d.fit_note ? [h('span', { class: 'f-fit', text: `May not fit: ${d.fit_note}` })] : []));
    keepFocus(row.detail, () => row.detail.replaceChildren(...body(f, handlers)));
  }

  function order() {
    const sorted = [...rows.values()].sort((a, b) => (a.finding.rank ?? 1e9) - (b.finding.rank ?? 1e9));
    keepFocus(list, () => sorted.forEach((row, i) => { if (list.children[i] !== row.li) list.insertBefore(row.li, list.children[i] || null); }));
  }
  function remove(id) {
    const row = rows.get(id);
    if (!row) return;
    const next = row.li.contains(document.activeElement) ? (row.li.nextElementSibling || row.li.previousElementSibling) : null;
    row.li.remove(); rows.delete(id);
    if (next) next.querySelector('.f-head').focus();
  }

  return {
    get count() { return rows.size; },
    upsert(f) { upsert(f); order(); handlers.changed(); },
    replace(all) {
      const ids = new Set((all || []).map((f) => f.id));
      for (const id of [...rows.keys()]) if (!ids.has(id)) remove(id);
      (all || []).forEach(upsert); order(); handlers.changed();
    },
    dismiss(id) { dismissed.add(id); remove(id); handlers.changed(); },
    clear() { dismissed.clear(); rows.clear(); list.replaceChildren(); handlers.changed(); },
  };
}
