// Documents tab: generate the document kit (deck, one-pager, agreement, CSR pack, media kit) and download it.
import { api, downloadFile } from '../api.js';
import { html, setHTML, ic, on, busy, toast, empty, fmtDate } from '../ui.js';
import { eventHead } from './eventTabs.js';

const BLURB = { deck: 'Tiered packages (Title, Gold, Silver, In-kind), audience and next steps.', one_pager: 'A single page to attach to a first email.', agreement: 'A plain-language agreement template with blanks to fill. Not legal advice.', csr_pack: 'Proposal pack for CSR teams and foundations, with a compliance checklist.', media_kit: 'Audience, offers and rate guidance for brand deals.' };

export async function mount(root, { id }) {
  const { event: ev } = await api.get('/events/' + id);
  let data = await api.get(`/events/${id}/documents`);
  const draw = () => setHTML(root, html`${eventHead(ev, 'docs')}
    <div class="kit-grid">${data.kinds.map((k) => html`<div class="card card-pad"><h2>${k.title}</h2><p class="muted">${BLURB[k.kind]}</p><button type="button" class="btn btn-primary" data-gen="${k.kind}">${ic('file', 'icon-sm')} Generate</button></div>`)}</div>
    <h2 class="mt-3">Your documents</h2>
    ${data.documents.length ? html`<div class="card"><div class="table-wrap"><table class="tbl cardify"><thead><tr><th scope="col">Document</th><th scope="col">Created</th><th scope="col">Size</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead><tbody>
      ${data.documents.map((d) => html`<tr><td><b>${d.title}</b></td><td>${fmtDate(d.created_at)}</td><td>${d.size_bytes ? Math.round(d.size_bytes / 1024) + ' KB' : ''}</td><td><button class="btn btn-sm" data-dl="${d.id}" data-name="${d.title}">${ic('download', 'icon-sm')} Download</button> <button class="btn btn-sm btn-danger" data-del="${d.id}">${ic('trash', 'icon-sm')}</button></td></tr>`)}</tbody></table></div></div>`
      : empty({ icon: 'file', title: 'No documents yet', text: 'Generate a deck first. You choose what to attach to each pitch in the Pitches tab.' })}
    <p class="muted mt-3">Amounts in the deck are suggestions scaled to your target. Review every document before you share it.</p>`);
  draw();
  const reload = async () => { data = await api.get(`/events/${id}/documents`); draw(); };
  on(root, 'click', '[data-gen]', (e, b) => busy(b, async () => { await api.post(`/events/${id}/documents`, { kind: b.dataset.gen }); await reload(); toast('Document created'); }));
  on(root, 'click', '[data-dl]', (e, b) => busy(b, () => downloadFile(`/documents/${b.dataset.dl}/download`, b.dataset.name + '.pdf')));
  on(root, 'click', '[data-del]', (e, b) => busy(b, async () => { await api.del('/documents/' + b.dataset.del); await reload(); }));
}
