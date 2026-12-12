// Plans and credits. Checkout is Razorpay in test mode; without keys the buttons explain what to set up.
import { api } from '../api.js';
import { html, setHTML, ic, on, busy, toast } from '../ui.js';

const LIMIT = (v, unit) => (v == null ? `Unlimited ${unit}` : `${v} ${unit}`);
const loadRazorpay = () => new Promise((ok, no) => { if (window.Razorpay) return ok(); const s = document.createElement('script'); s.src = 'https://checkout.razorpay.com/v1/checkout.js'; s.onload = ok; s.onerror = () => no(new Error('Could not load Razorpay Checkout')); document.head.appendChild(s); });

export async function mount(root) {
  let d = await api.get('/billing/plans');
  const draw = () => setHTML(root, html`<div class="page-head"><div><h1>Plans</h1><p>You are on <b>${d.plans.find((p) => p.id === d.current.plan).label}</b> with <b>${d.current.credits}</b> research credits left${d.current.renews_at ? ` · renews ${new Date(d.current.renews_at).toLocaleDateString()}` : ''}. One credit researches one sponsor.</p></div></div>
    ${!d.checkout.available ? html`<div class="banner warn">${ic('alert')}<div>Online payment is not set up on this server: ${d.checkout.reason}. ${d.dev_switch ? 'In dev mode you can switch plans below without paying.' : ''}</div></div>` : d.checkout.mode !== 'test' && d.checkout.mode !== 'mock' ? '' : html`<div class="banner">${ic('shield')}<div>Payments run in Razorpay <b>${d.checkout.mode} mode</b>: no real money moves.</div></div>`}
    <div class="kit-grid mt-3">${d.plans.map((p) => html`<div class="card card-pad ${p.id === d.current.plan ? 'plan-cur' : ''}"><h2>${p.label}</h2><p class="price"><b>${p.price_inr ? 'Rs ' + p.price_inr.toLocaleString('en-IN') : 'Free'}</b>${p.period ? ` / ${p.period}` : ''}</p>
      <ul class="plain"><li>${LIMIT(p.events, 'active events')}</li><li>${p.credits} research credits</li><li>${p.team} team member${p.team === 1 ? '' : 's'}</li>${p.workspaces ? html`<li>${p.workspaces} client workspaces</li>` : ''}<li>${p.dealRoom ? 'Deal room' : html`<span class="muted">No deal room</span>`}</li><li>${p.deliverables ? 'Deliverables tracker' : html`<span class="muted">No deliverables tracker</span>`}</li><li>${p.reports ? 'Sponsor reports (PDF and link)' : html`<span class="muted">No sponsor reports</span>`}</li>${p.whiteLabel ? html`<li>White-label documents</li>` : ''}</ul>
      ${p.id === d.current.plan ? html`<span class="pill">Current plan</span>` : p.price_inr ? html`<button type="button" class="btn btn-primary" data-buy="${p.id}" ${d.checkout.available ? '' : 'disabled'}>Choose ${p.label}</button>` : ''}
      ${d.dev_switch && p.id !== d.current.plan ? html`<button type="button" class="btn btn-sm" data-dev="${p.id}">Switch (dev)</button>` : ''}</div>`)}</div>
    <section class="card card-pad section-card mt-4"><div class="row-wrap"><div class="grow"><h2>Need more research?</h2><p class="muted">${d.topup.credits} extra credits for Rs ${d.topup.price_inr}. They do not expire.</p></div><button type="button" class="btn btn-primary" data-credits ${d.checkout.available ? '' : 'disabled'}>Buy credits</button></div></section>`);
  draw();
  const refresh = async () => { d = await api.get('/billing/plans'); draw(); };
  async function pay(body) {
    const c = await api.post('/billing/checkout', body);
    if (c.mock) { await api.post('/billing/mock-pay', { order_id: c.order_id }); toast('Mock payment done'); return refresh(); }
    await loadRazorpay();
    await new Promise((ok, no) => { const r = new window.Razorpay({ key: c.key_id, order_id: c.order_id, amount: c.amount, currency: c.currency, name: 'Reachwise', description: c.description,
      handler: async (resp) => { try { await api.post('/billing/verify', { razorpay_order_id: resp.razorpay_order_id, razorpay_payment_id: resp.razorpay_payment_id, razorpay_signature: resp.razorpay_signature }); toast('Payment received'); ok(); } catch (e) { no(e); } },
      modal: { ondismiss: () => ok() } }); r.open(); });
    await refresh();
  }
  const g = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, 'err'); } };
  on(root, 'click', '[data-buy]', (e, b) => busy(b, g(() => pay({ kind: 'plan', plan: b.dataset.buy }))));
  on(root, 'click', '[data-credits]', (e, b) => busy(b, g(() => pay({ kind: 'credits' }))));
  on(root, 'click', '[data-dev]', (e, b) => busy(b, g(async () => { await api.post('/billing/dev-plan', { plan: b.dataset.dev }); await refresh(); })));
}
