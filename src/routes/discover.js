// "Describe your audience" -> structured ICP -> AI web-search candidates -> add selected as leads (+ optional bulk LinkedIn drafts).
const express = require('express');
const { HttpError, wrap, must, fetchAll } = require('../http');
const { validateLead, validateCampaign, isUuid } = require('../validate');
const { scoreLead, statusForScore } = require('../services/scoring');
const { validateMessage } = require('../services/safety');
const llm = require('../services/llm');
const msg = require('../services/messaging');
const sequencer = require('../services/sequencer');
const icp = require('../services/icp');
const discovery = require('../services/discovery');
const { getOwned } = require('./common');

const router = express.Router();
const searching = new Set(); // one search per user at a time (searches are slow and cost LLM usage)
const MAX_SEARCH = 15; const MAX_ACCEPT = 25;
const normUrl = (u) => String(u || '').toLowerCase().replace(/\/+$/, '');
const text = (v, n, field) => { if (v === undefined || v === null || v === '') return null; if (typeof v !== 'string') throw new HttpError(400, `${field} must be text`); return v.trim().slice(0, n) || null; };

router.get('/status', wrap(async (req, res) => {
  res.json({ ai: llm.providerName(), sources: discovery.status(), can_search: discovery.available(), max_search: MAX_SEARCH, max_accept: MAX_ACCEPT });
}));

router.post('/parse', wrap(async (req, res) => {
  const b = req.body || {};
  const description = text(b.description, 1500, 'description');
  if (!description) throw new HttpError(400, 'Describe who you want to reach');
  res.json(await icp.parseAudience({ description, offer: text(b.offer, 500, 'offer'), goal: text(b.goal, 40, 'goal') }));
}));

router.post('/search', wrap(async (req, res) => {
  const b = req.body || {};
  const target = b.icp && typeof b.icp === 'object' ? b.icp : {};
  const q = {
    job_title: text(target.job_title, 200, 'job_title'), industry: text(target.industry, 200, 'industry'), location: text(target.location, 200, 'location'),
    company_type: text(target.company_type, 200, 'company_type'), description: text(target.description, 1500, 'description'),
    queries: Array.isArray(target.queries) ? target.queries.map((x) => text(x, 200, 'query')).filter(Boolean).slice(0, 5) : [],
    disqualifiers: Array.isArray(target.disqualifiers) ? target.disqualifiers.map((x) => text(x, 100, 'disqualifier')).filter(Boolean).slice(0, 4) : [],
  };
  if (!q.description && !q.job_title && !q.queries.length) throw new HttpError(400, 'Describe the audience first');
  const limit = Math.min(Math.max(parseInt(b.limit, 10) || 10, 1), MAX_SEARCH);
  if (!discovery.available()) throw new HttpError(503, 'AI web search is not configured: set ANTHROPIC_API_KEY, or run locally with LLM_PROVIDER=claude-cli', { code: 'search_unavailable' });
  if (searching.has(req.user.id)) throw new HttpError(409, 'A search is already running');
  searching.add(req.user.id);
  const t0 = Date.now();
  try {
    const candidates = await discovery.discover(q, { limit });
    res.json({ candidates, took_ms: Date.now() - t0, provider: llm.providerName() });
  } catch (e) {
    console.error('discover failed:', e.message);
    throw new HttpError(502, `Search failed: ${e.message}`);
  } finally { searching.delete(req.user.id); }
}));

// Add chosen candidates as leads (deduped, scored against the campaign) and optionally draft a LinkedIn message for each.
router.post('/accept', wrap(async (req, res) => {
  const b = req.body || {};
  const list = Array.isArray(b.candidates) ? b.candidates : [];
  if (!list.length) throw new HttpError(400, 'Select at least one person');
  if (list.length > MAX_ACCEPT) throw new HttpError(400, `At most ${MAX_ACCEPT} people at a time`);

  let campaign;
  if (b.campaign_id) { if (!isUuid(b.campaign_id)) throw new HttpError(400, 'campaign_id must be a valid id'); campaign = await getOwned(req.db, 'campaigns', b.campaign_id, 'Campaign'); }
  else {
    const t = b.icp && typeof b.icp === 'object' ? b.icp : {};
    const data = validateCampaign({ name: text(b.campaign_name, 200, 'campaign_name') || 'Discovered audience', job_title: t.job_title || undefined, industry: t.industry || undefined,
      location: t.location || undefined, company_type: t.company_type || undefined, icp_description: t.description || undefined, offer: text(b.offer, 1000, 'offer') || undefined });
    campaign = must(await req.db.from('campaigns').insert({ ...data, user_id: req.user.id }).select().single());
  }

  const existing = await fetchAll(() => req.db.from('leads').select('id,name,company,linkedin_url'));
  const haveUrl = new Set(existing.filter((l) => l.linkedin_url).map((l) => normUrl(l.linkedin_url)));
  const haveKey = new Set(existing.map((l) => `${String(l.name).toLowerCase()}|${String(l.company || '').toLowerCase()}`));

  const out = { campaign, added: [], skipped: [], drafts: 0, draft_errors: [] };
  const draft = b.draft && typeof b.draft === 'object' ? { channel: 'linkedin', context: text(b.draft.context, 500, 'context') } : null;
  const profile = draft ? await sequencer.getProfile(req.db, req.user.id) : null;

  for (const c of list) {
    let data;
    try {
      data = validateLead({ name: c.name, job_title: c.job_title || undefined, company: c.company || undefined, location: c.location || undefined,
        linkedin_url: c.linkedin_url || undefined, campaign_id: campaign.id });
    } catch (e) { out.skipped.push({ name: String(c && c.name || '?'), reason: 'invalid' }); continue; }
    const ev = /^https:\/\//i.test(c.evidence_url || '') ? String(c.evidence_url).slice(0, 500) : null;
    const key = `${data.name.toLowerCase()}|${String(data.company || '').toLowerCase()}`;
    if ((data.linkedin_url && haveUrl.has(normUrl(data.linkedin_url))) || haveKey.has(key)) { out.skipped.push({ name: data.name, reason: 'already_a_lead' }); continue; }
    const { score } = scoreLead(data, { job_title: campaign.job_title, industry: campaign.industry, location: campaign.location, company_type: campaign.company_type });
    const lead = must(await req.db.from('leads').insert({ ...data, lead_score: score, status: statusForScore('new', score), user_id: req.user.id,
      source: 'web_search', evidence_url: ev, evidence_note: text(c.evidence_note, 140, 'evidence_note') }).select().single());
    if (data.linkedin_url) haveUrl.add(normUrl(data.linkedin_url)); haveKey.add(key);
    out.added.push(lead);
    if (draft) {
      try {
        const gen = await llm.generateMessage({ lead, campaign, channel: 'linkedin', profile, context: draft.context, maxChars: 200 });
        const v = await validateMessage(gen);
        must(await req.db.from('generated_messages').insert({ user_id: req.user.id, lead_id: lead.id, campaign_id: campaign.id, channel: 'linkedin',
          subject: null, body: gen.body, provider: gen.provider, approval_status: 'pending', ...msg.vFields(v) }).select().single());
        out.drafts++;
      } catch (e) { out.draft_errors.push({ name: lead.name, error: String(e.message).slice(0, 120) }); }
    }
  }
  res.status(201).json(out);
}));

module.exports = router;
