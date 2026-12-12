// Pitches tab: write grounded pitches per sponsor (email, walk-in script, phone script), see the facts and sources used, then approve.
import { api } from '../api.js';
import { html, setHTML, ic, on, $, busy, toast, empty, cap, copyText } from '../ui.js';
import { eventHead } from './eventTabs.js';

const KIND = { email: 'Email', walkin: 'Walk-in script', phone: 'Phone script' };
const safeUrl = (u) => (/^https:\/\//i.test(u || '') ? u : '');

export async function mount(root, { id }) {
  const { event: ev } = await api.get('/events/' + id);
  let prospects = []; let pitches = []; let documents = []; let tone = ''; let openFacts = new Set();
  const load = async () => { let d; [prospects, pitches, d] = await Promise.all([api.get(`/events/${id}/prospects`), api.get(`/events/${id}/pitches`), api.get(`/events/${id}/documents`)]); documents = d.documents; };
  await load();
  const draw = () => {
    const byLead = {}; pitches.forEach((p) => { (byLead[p.lead_id] = byLead[p.lead_id] || []).push(p); });
    const live = prospects.filter((p) => p.deal_stage !== 'lost');
    setHTML(root, html`${eventHead(ev, 'pitch', html`<a class="btn" href="#/queue">${ic('shield', 'icon-sm')} Review queue</a>`)}
      <div class="card card-pad"><div class="row-wrap gap-3"><label for="p-tone">Tone</label><select class="select" id="p-tone"><option value="">Default for ${ev.segment}</option>${['student', 'professional', 'ngo'].map((t) => html`<option value="${t}" ${tone === t ? 'selected' : ''}>${cap(t)}</option>`)}</select>
        <button type="button" class="btn btn-primary" data-act="bulk">${ic('sparkles', 'icon-sm')} Draft emails for my suggested portfolio</button>
        <span class="muted">Drafts are never sent: they wait in the review queue until you approve them. Every claim cites a fact, shown below.</span></div></div>
      ${live.length ? live.map((p) => html`<section class="card card-pad mt-3"><div class="row between"><div><h2>${p.name}</h2><p class="muted">${cap(p.tier || '')} · ${p.fit_band || ''} fit${p.email ? ' · ' + p.email : ' · no email set'}</p></div>
        <div class="row-wrap"><button class="btn btn-sm" data-write="email" data-id="${p.id}">${ic('mail', 'icon-sm')} ${(byLead[p.id] || []).some((m) => m.channel === 'email') ? 'Rewrite email' : 'Write email'}</button><button class="btn btn-sm" data-write="walkin" data-id="${p.id}">Walk-in script</button><button class="btn btn-sm" data-write="phone" data-id="${p.id}">Phone script</button></div></div>
        ${(byLead[p.id] || []).map((m) => html`<div class="pitch mt-3"><div class="row-wrap"><span class="badge b-primary">${KIND[m.channel] || m.channel}</span><span class="badge ${m.approval_status === 'approved' ? 'b-ok' : m.approval_status === 'sent' ? 'b-ok' : ''}">${cap(m.approval_status)}</span><span class="badge ${m.validation_result === 'PASS' ? 'b-ok' : 'b-danger'}">Safety ${m.validation_result}</span>${m.reviewer_score != null ? html`<span class="badge b-info">Reviewer ${m.reviewer_score}/100</span>` : ''}<span class="badge">${m.provider === 'template' ? 'Template, not AI' : 'AI: ' + m.provider}</span>${m.tone ? html`<span class="badge">${cap(m.tone)}</span>` : ''}</div>
          ${m.subject ? html`<p><b>${m.subject}</b></p>` : ''}<pre class="pitch-body">${m.body}</pre>
          ${m.channel === 'email' ? html`<div class="row-wrap attach"><b>Attach:</b>${documents.length ? documents.map((d) => html`<label class="row-wrap"><input type="checkbox" data-attach="${m.id}" value="${d.id}" ${(m.attach_doc_ids || []).includes(d.id) ? 'checked' : ''} ${m.approval_status === 'sent' ? 'disabled' : ''}> ${d.title}</label>`) : html`<span class="muted">nothing (create documents in the Documents tab)</span>`}${m.attach_doc_ids && m.attach_doc_ids.length ? '' : html`<span class="muted">No attachment is the default for local sponsors.</span>`}</div>` : ''}<div class="row-wrap"><button class="btn btn-sm" data-copy="${m.id}">${ic('copy', 'icon-sm')} Copy</button>${m.approval_status === 'pending' ? html`<button class="btn btn-sm btn-primary" data-approve="${m.id}" ${m.validation_result === 'FAIL' ? 'disabled' : ''}>${ic('check', 'icon-sm')} Approve</button><a class="btn btn-sm" href="#/queue">Edit in queue</a>` : ''}<button class="btn btn-sm" data-facts="${m.id}">${ic('eye', 'icon-sm')} Facts used (${(m.facts_used || []).length})</button></div>
          ${openFacts.has(m.id) ? html`<ul class="reasons">${(m.facts_used || []).map((f) => html`<li>${factText(p, ev, f)}</li>`)}</ul>` : ''}</div>`)}</section>`)
      : empty({ icon: 'send', title: 'No sponsors to pitch yet', text: 'Find sponsors first.', actions: [{ label: 'Find sponsors', href: `#/events/${id}/prospects` }] })}`);
  };
  const factText = (p, e, fid) => {
    if (fid.startsWith('c:')) { const ev0 = ((p.company_info && p.company_info.evidence) || []).find((x) => x.id === fid.slice(2)); return ev0 ? html`${ev0.claim} ${safeUrl(ev0.url) ? html`<a href="${ev0.url}" target="_blank" rel="noopener noreferrer">source</a>` : ''}` : fid; }
    return ({ 'ev:name': 'Event name', 'ev:date': 'Event date', 'ev:city': 'City', 'ev:audience': 'Audience from your brief', 'ev:offer': 'Offer from your brief', 'ev:cred': 'Credibility from your brief', 'ev:ask': 'Ask sized for this sponsor' })[fid] || fid;
  };
  draw();
  on(root, 'change', '#p-tone', (e, el) => { tone = el.value; });
  const write = async (leadId, kind) => { const r = await api.post(`/events/${id}/prospects/${leadId}/pitch`, { kind, tone: tone || undefined }); await load(); draw(); if (r.message.validation_result === 'FAIL') toast('The draft failed the safety check; edit it in the queue.', 'err'); };
  on(root, 'click', '[data-write]', (e, b) => busy(b, () => write(b.dataset.id, b.dataset.write)));
  on(root, 'click', '[data-act="bulk"]', (e, b) => busy(b, async () => {
    await api.post(`/events/${id}/portfolio`);
    const r = await api.post(`/events/${id}/pitch-bulk`, { portfolio: true, tone: tone || undefined }); await load(); draw();
    toast(`${r.drafted.length} drafted${r.skipped.length ? `, ${r.skipped.length} skipped` : ''}`, r.drafted.length ? 'ok' : 'info');
  }));
  on(root, 'change', '[data-attach]', async (e, el) => { const mid = el.dataset.attach; const ids = [...root.querySelectorAll(`[data-attach="${mid}"]:checked`)].map((x) => x.value); try { await api.put(`/messages/${mid}/attachments`, { doc_ids: ids }); await load(); draw(); toast('Attachments updated. Approve the message again.'); } catch (x) { toast(x.message, 'err'); } });
  on(root, 'click', '[data-copy]', async (e, b) => { const m = pitches.find((x) => x.id === b.dataset.copy); toast((await copyText([m.subject, m.body].filter(Boolean).join('\n\n'))) ? 'Copied' : 'Copy failed', 'ok'); });
  on(root, 'click', '[data-facts]', (e, b) => { const k = b.dataset.facts; openFacts.has(k) ? openFacts.delete(k) : openFacts.add(k); draw(); });
  on(root, 'click', '[data-approve]', (e, b) => busy(b, async () => { await api.post(`/messages/${b.dataset.approve}/approve`); await load(); draw(); toast('Approved. Send it from the review queue.'); }));
}
