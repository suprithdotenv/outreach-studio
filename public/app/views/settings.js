import { api, currentUser, signOut } from '../api.js';
import { html, setHTML, ic, on, $, busy, toast, errorState, cap } from '../ui.js';
import { store, refresh } from '../store.js';

const zones = () => { try { return Intl.supportedValuesOf('timeZone'); } catch (e) { return ['UTC', 'America/New_York', 'America/Los_Angeles', 'Europe/London', 'Europe/Berlin', 'Asia/Kolkata', 'Asia/Tokyo', 'Australia/Sydney']; } };

export async function mount(root) {
  let s, st, user;
  try { [s, st, user] = await Promise.all([api.get('/settings'), api.get('/email/status'), currentUser()]); } catch (e) { setHTML(root, errorState(e.message)); on(root, 'click', '[data-act="retry"]', () => mount(root)); return {}; }
  store.settings = s; store.status = st;
  const bot = st.provider === 'resend';
  if (!s.sender_email && s.email && !/@localhost$/.test(s.email)) s.sender_email = s.email; // suggest the sign-in email
  const tz = s.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const list = zones(); if (!list.includes(tz)) list.unshift(tz);
  const T = (k, label, opts = {}) => html`<div class="field ${opts.full ? 'full' : ''}"><label for="s-${k}">${label}</label><input class="input" id="s-${k}" name="${k}" type="${opts.type || 'text'}" value="${s[k] || ''}" maxlength="${opts.max || 200}" ${opts.ph ? html`placeholder="${opts.ph}"` : ''} autocomplete="off">${opts.hint ? html`<span class="hint">${opts.hint}</span>` : ''}</div>`;
  const pct = Math.min(100, Math.round(((s.sent_today || 0) / (s.daily_limit || 30)) * 100));

  setHTML(root, html`<div class="page-head"><div><h1>Settings</h1><p>Your sender identity and the compliance details attached to every email.</p></div></div>
    <div class="provider-grid mb-4">
      <div class="provider ${st.provider !== 'mailto' ? 'ok' : 'warn'} grow"><span class="pi">${ic('mail')}</span><div><b>Email sending: ${st.provider === 'gmail' ? 'Gmail connected' : st.provider === 'resend' ? 'Automatic (Reachwise sender)' : 'Manual mode'}</b><p class="muted">${st.provider === 'resend' ? (st.sender && st.sender.configured ? `Approved emails go out automatically from ${st.sender.from} as "${s.sender_name || 'Your name'} via ${st.sender.brand}". Sponsors' replies go to ${st.sender.reply_to || 'your email (add it below)'}.${st.sender.replies_tracked ? ' Replies are also detected so follow-ups stop by themselves.' : ' Mark replies in the deal room so follow-ups stop.'}` : 'The sending address is not set on the server yet (RESEND_FROM_EMAIL), so emails cannot go out.') : 'No email provider is configured on the server. Reachwise prepares each email and you send it from your own mail app, then confirm. Nothing is marked sent until you do.'}</p></div></div>
      <div class="provider ${st.ai === 'anthropic' ? 'ok' : 'warn'} grow"><span class="pi">${ic('sparkles')}</span><div><b>Drafting: ${st.ai === 'anthropic' ? 'AI (Claude)' : 'Template drafts'}</b><p class="muted">${st.ai === 'anthropic' ? 'Drafts are written by Claude from the lead and campaign details you provide, then safety-checked.' : 'No AI key is configured, so drafts come from a fixed template and are labeled as such. They are still safety-checked.'}</p></div></div></div>
    ${!st.unsubscribe_configured ? html`<div class="banner warn mb-4">${ic('alert')}<div>The unsubscribe link secret is not configured on the server, so email sending is unavailable until the host sets it.</div></div>` : ''}
    <section class="card card-pad section-card mb-4"><h2>Send from your Gmail (optional)</h2>${st.gmail && st.gmail.connected ? html`<p>Connected as <b>${st.gmail.address}</b>. Approved emails are sent from your own Gmail account, so replies land in your inbox. Reachwise can only send; it cannot read your mail.</p><button type="button" class="btn btn-danger" id="gm-off">Disconnect Gmail</button>` : html`<p class="muted">${st.provider === 'resend' ? 'Not needed: emails already go out automatically. Connect Gmail only if you would rather pitches come from your own address.' : 'Connect your Gmail so pitches go out from your own address (no domain setup needed).'} Reachwise asks only for permission to send.</p>${st.gmail && st.gmail.configured ? html`<button type="button" class="btn btn-primary" id="gm-on">${ic('mail', 'icon-sm')} Connect Gmail${st.gmail.mock ? ' (mock)' : ''}</button>` : html`<div class="banner warn">${ic('alert')}<div>Gmail sending is not set up on this server yet (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and TOKEN_ENC_KEY). Until then, emails open in your mail app or go through Resend if the host configured it.</div></div>`}`}</section>
    <form id="sf" novalidate>
      <section class="card card-pad section-card"><h2>Sender identity</h2><p class="muted mb-4">Appears in the From line and replaces the [Your name] placeholder in drafts.</p><div class="form-grid">
        ${T('sender_name', 'Sender name *', { ph: 'Alex Rivera' })}${T('sender_email', bot ? 'Your email *' : 'Sender email *', { type: 'email', hint: bot ? 'Sponsors reply to this address. Emails are sent by Reachwise on your behalf, so no setup is needed.' : 'Must be on a domain verified with your email provider.', max: 254 })}${T('reply_to', 'Reply-to (optional)', { type: 'email', max: 254 })}
        ${T('city', 'Default city for events', { ph: 'Bangalore', max: 100 })}${T('full_name', 'Your full name')}${T('company', 'Your company')}${T('role', 'Your role')}</div></section>
      <section class="card card-pad section-card"><h2>Compliance</h2><p class="muted mb-4">Required in every cold email under CAN-SPAM and similar laws. Lawful basis for contacting people is your responsibility.</p><div class="form-grid">
        <div class="field full"><label for="s-physical_address">Physical mailing address *</label><textarea class="textarea" id="s-physical_address" name="physical_address" maxlength="500" placeholder="123 Main St, Suite 4, Springfield, USA">${s.physical_address || ''}</textarea><span class="hint">Added to the footer of every email, next to the unsubscribe link.</span></div>
        <div class="field full"><label for="s-signature">Signature</label><textarea class="textarea" id="s-signature" name="signature" maxlength="1000">${s.signature || ''}</textarea></div></div></section>
      <section class="card card-pad section-card"><h2>Sending limits</h2><p class="muted mb-4">Start low and increase slowly to protect your sender reputation.</p><div class="form-grid">
        <div class="field"><label for="s-daily_limit">Daily send limit: <b id="dl-val" class="num">${s.daily_limit || 30}</b></label><input id="s-daily_limit" name="daily_limit" type="range" min="1" max="200" value="${s.daily_limit || 30}"><span class="hint">1 to 200 emails per day.</span></div>
        <div class="field"><label for="s-timezone">Time zone</label><select class="select" id="s-timezone" name="timezone">${list.map((z) => html`<option ${z === tz ? 'selected' : ''}>${z}</option>`)}</select><span class="hint">Used for the daily limit and campaign send windows.</span></div>
        <div class="field full"><span class="label">Sent today: <b class="num">${s.sent_today || 0}</b> of ${s.daily_limit || 30}</span><div class="progress ${pct > 90 ? 'meter-danger' : pct > 70 ? 'meter-warn' : ''}" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="Sent today"><i data-css="--w:${pct}%"></i></div></div></div></section>
      <div class="row mt-4"><button type="submit" class="btn btn-primary" id="s-save">Save settings</button><span class="muted" id="s-note" role="status"></span></div></form>
    <section class="card card-pad section-card mt-5"><h2>Account</h2><div class="row-wrap mt-3"><div class="grow"><b>${user ? user.email : ''}</b><p class="muted">Signed in${user && user.dev ? ' in local dev mode (in-memory data, no real auth)' : ''}.</p></div>
      <button type="button" class="btn btn-danger" id="so">${ic('logout', 'icon-sm')} Sign out</button></div></section>
    <section class="card card-pad section-card"><h2>Good to know</h2><ul class="muted mt-2"><li>LinkedIn messages are copy-ready drafts only. Reachwise never connects to, automates or scrapes LinkedIn.</li><li>No open or click tracking is used.</li><li>Safety checks are heuristic: a human reviews every message.</li></ul></section>`);
  const form = $('#sf', root);
  form.elements.daily_limit.addEventListener('input', (e) => { $('#dl-val', root).textContent = e.target.value; });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    return busy($('#s-save', root), async () => {
      const body = {};
      for (const el of form.elements) {
        if (!el.name) continue;
        const v = el.value.trim();
        if (el.name === 'daily_limit') body.daily_limit = Number(v); else if (el.name === 'timezone') body.timezone = v; else body[el.name] = v || null;
      }
      const row = await api.put('/settings', body);
      store.settings = row; await refresh(['status']);
      $('#s-note', root).textContent = 'Saved'; toast('Settings saved');
    });
  });
  on(root, 'click', '#gm-on', (e, b) => busy(b, async () => { const r = await api.get('/email/gmail/connect'); location.href = r.url; }));
  on(root, 'click', '#gm-off', (e, b) => busy(b, async () => { await api.del('/email/gmail'); toast('Gmail disconnected'); mount(root); }));
  const gq = /gmail=(\w+)/.exec(location.hash); if (gq) toast({ connected: 'Gmail connected', denied: 'Gmail access was not granted', invalid: 'That sign-in link expired; try again', failed: 'Could not connect Gmail' }[gq[1]] || 'Done', gq[1] === 'connected' ? 'ok' : 'err');
  on(root, 'click', '#so', () => signOut());
  return {};
}
