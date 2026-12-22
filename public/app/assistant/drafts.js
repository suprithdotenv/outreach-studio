// Approval cards. Nothing here is reachable by voice: approve and send only happen on an explicit tap, one message at a time.
import { api } from '../api.js';
import { h, safeUrl, extLink, sentenceCase, confirmButton, keepFocus } from './dom.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PROFILE = [['sender_name', 'Your name'], ['sender_email', 'Your email'], ['physical_address', 'Postal address']];

export function createDrafts(container) {
  const cards = new Map(); // message_id -> card
  let account = null; // { email status, settings }

  async function refreshAccount() {
    try {
      const [status, settings] = await Promise.all([api.get('/email/status'), api.get('/settings')]);
      account = { status, settings };
    } catch (e) { account = null; }
    cards.forEach(render);
  }

  function upsert(draft) {
    if (!draft || !draft.message_id) return null;
    let card = cards.get(draft.message_id);
    if (!card) {
      card = { d: draft, root: h('li', { class: 'draft', tabindex: '-1' }), editing: false, mail: null, error: '', busy: false, form: {} };
      cards.set(draft.message_id, card);
      container.append(card.root);
      render(card);
      if (!account) refreshAccount();
    } else if (JSON.stringify(card.d) !== JSON.stringify(draft)) {
      if (card.d.body !== draft.body || card.d.approval_status !== draft.approval_status) card.mail = null;
      card.d = { ...card.d, ...draft };
      if (!card.editing) render(card);
    }
    return card.root;
  }

  async function run(card, fn) {
    if (card.busy) return;
    const active = document.activeElement;
    const hadFocus = card.root.contains(active);
    const label = hadFocus ? active.getAttribute('data-key') || active.textContent : '';
    card.busy = true; card.error = ''; card.focusSend = false; render(card);
    try { await fn(); } catch (e) {
      const details = (e.data && e.data.details) || {};
      if (details.validation) Object.assign(card.d, { validation_result: details.validation.result, validation_issues: details.validation.issues, explanation: details.validation.explanation });
      card.error = e instanceof TypeError ? 'You seem to be offline. Nothing changed.' : e.message;
      if (['daily_limit', 'sender_not_configured', 'sender_incomplete'].includes(e.code)) await refreshAccount();
    }
    card.busy = false; render(card);
    // Busy buttons are disabled and lose focus; give it back unless the person has moved on.
    const now = document.activeElement;
    if (!hadFocus || (now && now !== document.body && !card.root.contains(now))) return;
    const send = card.root.querySelector('.send-area :is(input, textarea, button, a)');
    const same = [...card.root.querySelectorAll('button')].find((b) => (b.getAttribute('data-key') || b.textContent) === label && !b.disabled);
    const target = (card.focusSend && send) || same || send || card.root.querySelector('button:not([disabled]), input, a') || card.root;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'nearest' });
  }
  const apply = (card, m) => Object.assign(card.d, {
    subject: m.subject, body: m.body, approval_status: m.approval_status, send_status: m.send_status,
    validation_result: m.validation_result, validation_issues: m.issues || m.validation_issues, explanation: m.explanation,
  });

  function render(card) { keepFocus(card.root, () => paint(card)); }
  function paint(card) {
    const { d, root } = card;
    const id = d.message_id;
    const btn = (label, cls, fn, disabled) => h('button', { type: 'button', class: `btn ${cls}`, text: label, disabled: disabled || card.busy, onclick: fn });
    const sent = d.approval_status === 'sent' || d.send_status === 'sent';
    const rejected = d.approval_status === 'rejected';
    const approved = d.approval_status === 'approved' && !sent;
    const state = sent ? 'Sent' : rejected ? 'Rejected, not sent' : approved ? 'Approved, not sent' : 'Draft, not sent';
    const head = h('div', { class: 'draft-head' }, h('span', { class: `badge ${sent ? 'ok' : ''}`, text: state }), h('strong', { text: d.name || 'Message' }));
    if (rejected) { root.replaceChildren(head); return; }

    const source = d.to_source && safeUrl(d.to_source) ? h('p', { class: 'muted' }, 'Address from ', extLink(d.to_source))
      : d.to ? h('p', { class: 'muted', text: d.to_source ? sentenceCase(d.to_source) : 'Address saved on your contact record.' }) : null;

    let recipient;
    if (d.to) recipient = h('div', {}, h('p', {}, h('span', { class: 'muted', text: 'To ' }), h('span', { text: d.to })), source);
    else {
      const input = h('input', { type: 'email', id: `to-${id}`, maxlength: 254, value: card.form.to || '', oninput: (e) => { card.form.to = e.target.value; } });
      recipient = h('form', {
        class: 'inline-form', onsubmit: (e) => {
          e.preventDefault();
          run(card, async () => {
            const to = (card.form.to || '').trim();
            if (!EMAIL_RE.test(to)) throw new Error('Enter a valid email address.');
            await api.put(`/leads/${d.lead_id}`, { email: to });
            d.to = to.toLowerCase(); d.to_source = 'address added by you';
          });
        },
      }, h('label', { for: `to-${id}`, text: 'No email address yet. Who should this go to?' }), input, h('button', { type: 'submit', class: 'btn', text: 'Save address', disabled: card.busy }));
    }

    let content;
    if (card.editing) {
      const subject = h('input', { id: `s-${id}`, maxlength: 300, value: card.form.subject ?? d.subject ?? '', oninput: (e) => { card.form.subject = e.target.value; } });
      const text = h('textarea', { id: `b-${id}`, maxlength: 5000, rows: 10, oninput: (e) => { card.form.body = e.target.value; } });
      text.value = card.form.body ?? d.body ?? '';
      content = h('div', { class: 'edit' },
        h('label', { for: `s-${id}`, text: 'Subject' }), subject,
        h('label', { for: `b-${id}`, text: 'Message' }), text,
        d.approval_status === 'approved' && h('p', { class: 'muted', text: 'Saving a change removes the approval.' }),
        h('div', { class: 'actions' },
          btn('Save changes', 'primary', () => run(card, async () => {
            const m = await api.put(`/messages/${id}`, { subject: subject.value, body: text.value });
            apply(card, m); card.editing = false; card.mail = null; card.form = {};
          })),
          btn('Cancel', 'ghost', () => { card.editing = false; card.form = {}; render(card); })));
    } else {
      content = h('div', {}, h('p', { class: 'subject', text: d.subject || '(no subject)' }), h('div', { class: 'msg-body', text: d.body || '', tabindex: 0 }));
    }

    const issues = (d.validation_issues || []).map((i) => (typeof i === 'string' ? i : [sentenceCase(i.category), i.severity ? `(${i.severity})` : '', i.match ? `"${i.match}"` : ''].filter(Boolean).join(' ')));
    const fail = d.validation_result === 'FAIL';
    const safety = h('div', { class: `safety ${fail ? 'fail' : ''}` },
      h('p', { text: fail ? 'Safety check failed. Edit the message before approving.' : d.validation_result === 'PASS' ? 'Safety check passed. Please still read it yourself.' : 'Safety check not run yet.' }),
      fail && d.explanation ? h('p', { text: d.explanation }) : null,
      issues.length ? h('ul', {}, issues.map((t) => h('li', { text: t }))) : null);

    const parts = [head, recipient, content, safety];
    if (!sent && !card.editing) {
      const actions = h('div', { class: 'actions' },
        btn('Edit', '', () => { card.editing = true; card.form = {}; render(card); root.querySelector('textarea').focus(); }),
        confirmButton('Reject', 'Tap again to reject', 'btn ghost', () => run(card, async () => { apply(card, await api.post(`/messages/${id}/reject`)); }), { disabled: card.busy }));
      if (!approved) actions.append(btn('Approve', 'primary', () => run(card, async () => { apply(card, await api.post(`/messages/${id}/approve`)); card.focusSend = true; await refreshAccount(); }), fail));
      parts.push(actions);
      if (approved) parts.push(sendArea(card, btn));
    }
    if (sent) parts.push(h('p', { class: 'muted', text: `Sent to ${d.to || 'the recipient'}.` }));
    if (card.error) parts.push(h('p', { class: 'error-text', role: 'alert', text: card.error }));
    root.replaceChildren(...parts.filter(Boolean));
  }

  function sendArea(card, btn) {
    const { d } = card;
    const id = d.message_id;
    if (!account) return h('div', { class: 'send-area' }, h('p', { class: 'muted', text: 'Could not check your sending setup.' }), btn('Check again', '', refreshAccount));
    const { status, settings } = account;
    const mailto = status.provider === 'mailto';
    const area = h('div', { class: 'send-area' });
    const missing = status.missing || [];
    if (missing.length) {
      const fields = PROFILE.map(([key, label]) => {
        const input = h(key === 'physical_address' ? 'textarea' : 'input', { id: `${key}-${id}`, maxlength: key === 'physical_address' ? 500 : 200, type: key === 'sender_email' ? 'email' : null, rows: key === 'physical_address' ? 2 : null, oninput: (e) => { card.form[key] = e.target.value; } });
        input.value = card.form[key] ?? settings[key] ?? '';
        return [h('label', { for: `${key}-${id}`, text: label }), input];
      });
      area.append(h('form', {
        class: 'inline-form', onsubmit: (e) => {
          e.preventDefault();
          run(card, async () => {
            const patch = {};
            for (const [key] of PROFILE) patch[key] = (card.form[key] ?? settings[key] ?? '').trim();
            if (Object.values(patch).some((v) => !v)) throw new Error('Fill in all three fields.');
            await api.put('/settings', patch);
            await refreshAccount();
          });
        },
      }, h('p', { text: 'Finish your sender details before sending. Your postal address appears in the footer of every email.' }), fields, h('button', { type: 'submit', class: 'btn', text: 'Save details', disabled: card.busy })));
      return area;
    }
    if (status.sender && !status.sender.configured) {
      area.append(h('p', { class: 'error-text', text: 'This server has no sending address configured yet, so emails cannot be sent.' }));
      return area;
    }
    const limit = settings.daily_limit && settings.sent_today >= settings.daily_limit;
    if (limit) area.append(h('p', { class: 'error-text', text: `Daily limit of ${settings.daily_limit} emails reached. Try again tomorrow.` }));
    if (!d.to) { area.append(h('p', { class: 'muted', text: 'Add a recipient to send.' })); return area; }
    if (!mailto) {
      area.append(btn(`Send to ${d.to}`, 'primary', () => run(card, async () => {
        const out = await api.post(`/messages/${id}/send`);
        if (out.sent) { d.approval_status = 'sent'; d.send_status = 'sent'; await refreshAccount(); }
      }), limit));
    } else if (!card.mail) {
      area.append(h('p', { class: 'muted', text: `Reachwise cannot send for you here. This opens your own mail app, addressed to ${d.to}.` }),
        btn('Open mail app', 'primary', () => run(card, async () => {
          const out = await api.post(`/messages/${id}/send`);
          if (out.sent) { d.approval_status = 'sent'; d.send_status = 'sent'; return; }
          card.mail = out;
          const href = safeUrl(out.mailto, ['mailto:']);
          if (href) window.location.href = href;
        }), limit));
    } else {
      const href = safeUrl(card.mail.mailto, ['mailto:']);
      area.append(h('p', { text: 'Send it from your mail app, then confirm here. It is not marked sent until you do.' }),
        h('div', { class: 'actions' },
          href && h('a', { class: 'btn', href, text: 'Open again' }),
          btn('Copy text', '', (e) => { const b = e.currentTarget; navigator.clipboard.writeText(card.mail.copyText).then(() => { b.textContent = 'Copied'; }, () => { card.error = 'Could not copy.'; render(card); }); }),
          btn('I sent it', 'primary', () => run(card, async () => { apply(card, await api.post(`/messages/${id}/mark-sent`)); d.approval_status = 'sent'; await refreshAccount(); }))));
    }
    return area;
  }

  // Drafts that no longer exist on the server (rejected or dismissed elsewhere) leave the screen.
  function prune(ids) {
    for (const [id, card] of cards) if (!ids.has(id) && !card.editing && !card.busy && card.d.approval_status !== 'rejected') { card.root.remove(); cards.delete(id); }
  }
  return { upsert, refreshAccount, prune, get size() { return cards.size; }, clear() { cards.clear(); } };
}
