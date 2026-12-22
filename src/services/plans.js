// Plans and limits (prices are starting hypotheses from the startup plan, in INR). Enforced server-side.
const PLANS = {
  free:   { id: 'free',   label: 'Free',            price_inr: 0,    period: null,       events: 1,        credits: 25,   team: 1,  workspaces: 0,  dealRoom: false, deliverables: false, reports: false, marketplaceSend: true, branding: true,  whiteLabel: false },
  club:   { id: 'club',   label: 'Club',            price_inr: 499,  period: 'semester', events: 3,        credits: 150,  team: 3,  workspaces: 0,  dealRoom: true,  deliverables: false, reports: false, marketplaceSend: true, branding: false, whiteLabel: false },
  fest:   { id: 'fest',   label: 'Fest / Organiser', price_inr: 1999, period: 'month',   events: Infinity, credits: 600,  team: 10, workspaces: 0,  dealRoom: true,  deliverables: true,  reports: true,  marketplaceSend: true, branding: false, whiteLabel: false },
  agency: { id: 'agency', label: 'Agency',          price_inr: 7999, period: 'month',    events: Infinity, credits: 2500, team: 25, workspaces: 25, dealRoom: true,  deliverables: true,  reports: true,  marketplaceSend: true, branding: false, whiteLabel: true },
};
const TOPUP = { credits: 100, price_inr: 199 };

const limitsFor = (plan) => PLANS[plan] || PLANS.free;
const publicPlans = () => Object.values(PLANS).map((p) => ({ ...p, events: p.events === Infinity ? null : p.events }));

module.exports = { PLANS, TOPUP, limitsFor, publicPlans };
