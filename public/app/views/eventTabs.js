// Shared header + tab bar for an event workspace (#/events/:id/...).
import { html, ic } from '../ui.js';

export const TABS = [['', 'Brief'], ['prospects', 'Sponsors'], ['pitch', 'Pitches'], ['docs', 'Documents'], ['deals', 'Deal room'], ['deliver', 'Deliverables'], ['report', 'Report'], ['memory', 'Memory']];
export const eventHead = (ev, active, actions = '') => html`<div class="page-head"><div><p class="crumb"><a href="#/events">Events</a> / ${ev.segment}</p><h1>${ev.name}</h1>
  <p>${[ev.city, ev.event_date, ev.audience && ev.audience.size ? `${ev.audience.size.toLocaleString('en-IN')} people` : '', ev.target_amount ? `raising Rs ${Number(ev.target_amount).toLocaleString('en-IN')}` : ''].filter(Boolean).join(' · ') || 'Brief not filled in yet'}</p></div>
  <div class="actions">${actions}</div></div>
  <nav class="tabs ev-tabs" aria-label="Event sections">${TABS.map(([k, label]) => html`<a class="tab" href="#/events/${ev.id}${k ? '/' + k : ''}" ${k === active ? html`aria-selected="true"` : html`aria-selected="false"`}>${label}</a>`)}</nav>`;
export const rupees = (n) => (n == null || n === '' ? '' : 'Rs ' + Number(n).toLocaleString('en-IN'));
export { ic };
