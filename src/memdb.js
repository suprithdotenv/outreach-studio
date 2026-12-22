// DEV MODE ONLY: tiny in-memory stand-in for the subset of the supabase-js query
// builder used by this app. Data is lost on restart. Not used when Supabase env vars are set.
const { randomUUID } = require('crypto');

const TABLES = ['profiles', 'leads', 'campaigns', 'generated_messages', 'outreach_history', 'follow_ups', 'sequence_steps', 'enrollments', 'suppressions',
  'organisations', 'org_members', 'org_invites', 'workspaces', 'events', 'companies', 'research_jobs', 'documents', 'deal_notes', 'deliverables',
  'event_reports', 'business_profiles', 'proposals', 'email_accounts', 'payments', 'credit_ledger', 'outreach_events',
  'brain_conversations', 'brain_messages', 'brain_tasks', 'brain_events', 'brain_findings', 'brain_memories', 'brain_usage'];
const ORG_SHARED = new Set(['events', 'documents', 'deal_notes', 'deliverables', 'event_reports', 'leads', 'generated_messages']);
const ORG_READ = new Set(['research_jobs', 'outreach_events']);

let eventCursor = 0;
// Assistant tables: the owner reads; only memories are writable with a user's token (mirrors 006_assistant.sql).
const BRAIN_USER_WRITE = new Set(['brain_memories']);

const DEFAULTS = {
  brain_conversations: () => ({ event_id: null, title: 'New conversation', objective: {}, turn_token: null, turn_started_at: null }),
  brain_messages: () => ({ content: [], text: '', turn_id: null }),
  brain_tasks: () => ({ status: 'queued', params: {}, result: null, error: null, attempts: 0, lease_token: null, locked_at: null, cancel_requested_at: null }),
  brain_events: () => ({ n: ++eventCursor, task_id: null, payload: {} }),
  brain_findings: () => ({ task_id: null, data: {}, lead_id: null, dismissed: false }),
  brain_memories: () => ({ source: 'said' }),
  brain_usage: () => ({}),
  leads: () => ({ status: 'new', lead_score: 0, campaign_id: null, email: null, company: null, job_title: null, linkedin_url: null, industry: null, location: null, pipeline_stage: 'new', position: 0, source: 'manual', unsubscribed_at: null, notes: null, tags: [], org_id: null, event_id: null, company_id: null, tier: null, ask_min: null, ask_max: null, capacity_score: null, willingness_score: null, reply_score: null, expected_value: null, fit_band: null, reasons: [], routes: [], channel_best: null, route_confidence: null, portfolio_role: null, user_feedback: null, deal_stage: 'researched', deal_amount: null, deal_in_kind: null, source_ref: null, feature_snapshot: null, evidence_url: null, evidence_note: null }),
  campaigns: () => ({ industry: null, company_type: null, job_title: null, location: null, icp_description: null, offer: null, status: 'draft', send_window_start: null, send_window_end: null }),
  generated_messages: () => ({ approval_status: 'pending', campaign_id: null, subject: null, sent_at: null, issues: [], step_no: 1, enrollment_id: null, send_status: 'none', provider_message_id: null, error: null, org_id: null, event_id: null, tone: null, facts_used: [], reviewer_score: null, original_body: null, attach_doc_ids: [], example_ids: [], prompt_version: null }),
  sequence_steps: () => ({ delay_days: 0, subject_hint: null, body_hint: null }),
  enrollments: () => ({ status: 'active', current_step: 1, next_send_at: null, last_sent_at: null }),
  suppressions: () => ({ reason: 'do_not_contact' }),
  outreach_history: () => ({ message_id: null }),
  follow_ups: () => ({ status: 'pending', message_id: null }),
  profiles: () => ({ sender_name: null, sender_email: null, reply_to: null, signature: null, daily_limit: 30, timezone: 'UTC', physical_address: null, onboarding_done: false, city: 'Bangalore', active_org_id: null, segment: null }),
  organisations: () => ({ kind: 'club', city: null, plan: 'free', plan_renews_at: null, credits: 25, credits_period_start: new Date().toISOString() }),
  org_members: () => ({ role: 'member', email: null }),
  org_invites: () => ({ role: 'member', accepted_at: null }),
  workspaces: () => ({ kind: 'client' }),
  events: () => ({ org_id: null, workspace_id: null, previous_event_id: null, name: 'Untitled event', segment: 'club', event_type: null, city: null, event_date: null, money_needed_by: null, audience: {}, ask_type: null, ask_min: null, ask_max: null, target_amount: null, offer: [], constraints: [], credibility: [], field_confidence: {}, chat: [], status: 'draft' }),
  companies: () => ({ website: null, city: null, category: null, tier: null, size_hint: null, description: null, tags: [], evidence: [], routes: [], open_to_sponsor: false, source: 'research' }),
  research_jobs: () => ({ org_id: null, event_id: null, kind: 'discover', status: 'queued', params: {}, result: null, error: null, attempts: 0, locked_at: null }),
  documents: () => ({ org_id: null, event_id: null, mime: 'application/pdf', size_bytes: null, version: 1 }),
  deal_notes: () => ({ org_id: null, event_id: null, kind: 'note' }),
  deliverables: () => ({ org_id: null, owner_label: null, due_date: null, status: 'todo', proof_url: null }),
  event_reports: () => ({ org_id: null, lead_id: null, stats: {}, photos: [], summary: null, document_id: null, published: false }),
  business_profiles: () => ({ company_id: null, city: null, categories: [], audience: null, budget_min: null, budget_max: null, sponsor_types: [], description: null, contact_email: null, open_to_sponsor: true, status: 'active' }),
  proposals: () => ({ org_id: null, event_id: null, match_score: null, ask_amount: null, status: 'new' }),
  email_accounts: () => ({ provider: 'gmail', token_enc: null, status: 'active' }),
  payments: () => ({ plan: null, credits: null, provider: 'razorpay', provider_order_id: null, provider_payment_id: null, status: 'created' }),
  credit_ledger: () => ({ ref: null }),
  outreach_events: () => ({ org_id: null, event_id: null, lead_id: null, company_id: null, model_version: null, payload: {} }),
};

function createMemoryDb() {
  const store = {};
  TABLES.forEach((t) => { store[t] = []; });
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const err = (code, message) => ({ code, message });

  function uniqueViolation(table, candidate, ignoreId) {
    if (table === 'profiles') return false;
    const clash = (keys) => store[table].some((r) => r.id !== ignoreId && keys.every((k) => r[k] === candidate[k]));
    if (table === 'brain_messages') return clash(['conversation_id', 'seq']);
    if (table === 'brain_findings') return clash(['conversation_id', 'key']);
    if (table === 'brain_usage') return clash(['user_id', 'day', 'kind', 'slot']);
    if (table === 'brain_tasks') {
      const live = (r) => ['queued', 'running'].includes(r.status) && !r.cancel_requested_at;
      return live(candidate) && store.brain_tasks.some((r) => r.id !== ignoreId && r.conversation_id === candidate.conversation_id && live(r));
    }
    if (table.startsWith('brain_')) return false;
    if (table === 'companies') return store.companies.some((r) => r.id !== ignoreId && r.name_key === candidate.name_key && (r.city_key || '') === (candidate.city_key || ''));
    if (table === 'org_members') return store.org_members.some((r) => r.id !== ignoreId && r.org_id === candidate.org_id && r.user_id === candidate.user_id);
    if (table === 'business_profiles' && store.business_profiles.some((r) => r.id !== ignoreId && r.slug === candidate.slug)) return true;
    if (table === 'org_invites' && store.org_invites.some((r) => r.id !== ignoreId && r.token === candidate.token)) return true;
    if (table === 'event_reports' && store.event_reports.some((r) => r.id !== ignoreId && r.token === candidate.token)) return true;
    if (table === 'proposals') return store.proposals.some((r) => r.id !== ignoreId && r.business_profile_id === candidate.business_profile_id && (r.event_id || null) === (candidate.event_id || null));
    const others = store[table].filter((r) => r.id !== ignoreId && r.user_id === candidate.user_id);
    if (table === 'leads' && candidate.email) {
      return others.some((r) => r.email && r.email.toLowerCase() === candidate.email.toLowerCase());
    }
    if (table === 'generated_messages' && candidate.approval_status !== 'rejected') {
      return others.some((r) => r.lead_id === candidate.lead_id && r.channel === candidate.channel && r.approval_status !== 'rejected'
        && (r.enrollment_id || null) === (candidate.enrollment_id || null) && (r.step_no || 1) === (candidate.step_no || 1));
    }
    if (table === 'enrollments') return others.some((r) => r.campaign_id === candidate.campaign_id && r.lead_id === candidate.lead_id);
    if (table === 'sequence_steps') return others.some((r) => r.campaign_id === candidate.campaign_id && r.step_no === candidate.step_no);
    if (table === 'email_accounts') return others.some((r) => r.provider === candidate.provider);
    if (table === 'suppressions') return others.some((r) => r.email.toLowerCase() === candidate.email.toLowerCase());
    return false;
  }

  function cascadeLead(leadId) {
    ['generated_messages', 'outreach_history', 'follow_ups', 'enrollments', 'deal_notes', 'deliverables'].forEach((t) => {
      store[t] = store[t].filter((r) => r.lead_id !== leadId);
    });
    store.event_reports = store.event_reports.filter((r) => r.lead_id !== leadId);
  }
  function cascadeEvent(eventId) {
    ['research_jobs', 'documents', 'deal_notes', 'deliverables', 'event_reports'].forEach((t) => { store[t] = store[t].filter((r) => r.event_id !== eventId); });
    store.leads.forEach((r) => { if (r.event_id === eventId) r.event_id = null; });
  }
  const isMember = (uid, orgId) => !!orgId && store.org_members.some((m) => m.org_id === orgId && m.user_id === uid);
  const isOwner = (uid, orgId) => !!orgId && store.org_members.some((m) => m.org_id === orgId && m.user_id === uid && m.role === 'owner');

  // Mirrors the DB check constraint: a FAIL message can never be approved or sent.
  const checkViolation = (table, row) => table === 'generated_messages'
    && ['approved', 'sent'].includes(row.approval_status) && row.validation_result !== 'PASS';
  const likeRe = (pat) => new RegExp('^' + String(pat).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*') + '$', 'i');

  class Query {
    // userId === null means the service-role (admin) client: RLS bypassed.
    constructor(userId, table) {
      this.admin = userId === null;
      this.userId = userId; this.table = table; this.op = 'select'; this.rangeOpt = null;
      this.filters = []; this.payload = null; this.orderBy = null; this.max = null;
      this.mode = 'many'; this.countOpt = null; this.head = false;
    }
    select(_cols, opts = {}) { this.countOpt = opts.count || null; this.head = !!opts.head; return this; }
    insert(rows) { this.op = 'insert'; this.payload = rows; return this; }
    upsert(rows, opts = {}) { this.op = 'upsert'; this.payload = rows; this.conflict = String(opts.onConflict || 'id').split(',').map((s) => s.trim()); return this; }
    update(patch) { this.op = 'update'; this.payload = patch; return this; }
    delete() { this.op = 'delete'; return this; }
    eq(c, v) { this.filters.push((r) => r[c] === v); return this; }
    neq(c, v) { this.filters.push((r) => r[c] !== v); return this; }
    in(c, vs) { this.filters.push((r) => vs.includes(r[c])); return this; }
    gt(c, v) { this.filters.push((r) => r[c] != null && r[c] > v); return this; }
    gte(c, v) { this.filters.push((r) => r[c] != null && r[c] >= v); return this; }
    lt(c, v) { this.filters.push((r) => r[c] != null && r[c] < v); return this; }
    lte(c, v) { this.filters.push((r) => r[c] != null && r[c] <= v); return this; }
    ilike(c, pat) { this.filters.push((r) => r[c] != null && likeRe(pat).test(String(r[c]))); return this; }
    // Only "col.ilike.pattern,col2.ilike.pattern" is supported.
    or(expr) {
      const parts = String(expr).split(',').map((p) => /^(\w+)\.ilike\.(.*)$/.exec(p));
      this.filters.push((r) => parts.some((m) => m && r[m[1]] != null && likeRe(m[2]).test(String(r[m[1]]))));
      return this;
    }
    range(a, b) { this.rangeOpt = [a, b]; return this; }
    is(c, v) { this.filters.push((r) => (v === null ? r[c] == null : r[c] === v)); return this; }
    order(c, o = {}) { this.orderBy = { c, asc: o.ascending !== false }; return this; }
    limit(n) { this.max = n; return this; }
    single() { this.mode = 'single'; return this; }
    maybeSingle() { this.mode = 'maybe'; return this; }
    then(resolve, reject) { return Promise.resolve(this.run()).then(resolve, reject); }

    // Mirrors the RLS policies of 005_sponsorship.sql. write=true for insert/update/delete checks.
    owns(r, write) {
      if (this.admin) return true;
      const me = this.userId; const t = this.table;
      if (t.startsWith('brain_')) return r.user_id === me && (!write || BRAIN_USER_WRITE.has(t));
      if (t === 'profiles') return r.id === me;
      if (t === 'organisations') return write ? isOwner(me, r.id) : (r.owner_id === me || isMember(me, r.id));
      if (t === 'org_members') return write ? (isOwner(me, r.org_id) && r.role !== 'owner') : (r.user_id === me || isMember(me, r.org_id));
      if (t === 'org_invites') return isOwner(me, r.org_id);
      if (t === 'workspaces') return write ? isOwner(me, r.org_id) : isMember(me, r.org_id);
      if (t === 'companies') return !write;
      if (t === 'payments' || t === 'credit_ledger') return !write && isMember(me, r.org_id);
      if (t === 'business_profiles') return r.user_id === me || (!write && r.open_to_sponsor && r.status === 'active');
      if (t === 'proposals') { const b = store.business_profiles.find((x) => x.id === r.business_profile_id); return (!write && r.user_id === me) || !!(b && b.user_id === me); }
      if (r.user_id === me) return true;
      if (ORG_SHARED.has(t) || (!write && ORG_READ.has(t))) return isMember(me, r.org_id);
      return false;
    }

    matched() {
      return store[this.table].filter((r) => this.owns(r, this.op !== 'select') && this.filters.every((f) => f(r)));
    }

    run() {
      const { table } = this;
      let rows; let total = null;
      if (this.op === 'upsert') { // existing row with the same conflict key (same owner) is updated, else inserted
        rows = [];
        for (const item of Array.isArray(this.payload) ? this.payload : [this.payload]) {
          const hit = store[table].find((r) => this.owns(r, true) && this.conflict.every((k) => r[k] === item[k]));
          if (hit) {
            const next = { ...hit, ...clone(item), updated_at: new Date().toISOString() };
            if (uniqueViolation(table, next, hit.id)) return { data: null, error: err('23505', 'duplicate') };
            Object.assign(hit, next); rows.push(hit);
          } else {
            const r = new Query(this.userId, table).insert(item).run();
            if (r.error) return r;
            rows.push(store[table][store[table].length - 1]);
          }
        }
      } else if (this.op === 'insert') {
        const items = Array.isArray(this.payload) ? this.payload : [this.payload];
        rows = [];
        for (const item of items) {
          const now = new Date().toISOString();
          const row = { id: randomUUID(), created_at: now, updated_at: now, ...DEFAULTS[table](), ...clone(item) };
          if (!this.admin) {
            const me = this.userId; let okRow;
            if (table === 'profiles') okRow = row.id === me;
            else if (table === 'organisations') okRow = row.owner_id === me;
            else if (['org_invites', 'workspaces'].includes(table)) okRow = isOwner(me, row.org_id);
            else if (['org_members', 'companies', 'payments', 'credit_ledger'].includes(table)) okRow = false;
            else if (table.startsWith('brain_')) okRow = BRAIN_USER_WRITE.has(table) && row.user_id === me;
            else if (table === 'research_jobs') okRow = row.user_id === me && row.status === 'queued';
            else if (table === 'proposals') okRow = row.user_id === me && row.status === 'new';
            else okRow = row.user_id === me;
            if (okRow && row.org_id && table !== 'organisations' && 'user_id' in row && !isMember(me, row.org_id)) okRow = false;
            if (!okRow) return { data: null, error: err('42501', 'RLS violation') };
          }
          if (uniqueViolation(table, row)) return { data: null, error: err('23505', 'duplicate') };
          if (checkViolation(table, row)) return { data: null, error: err('23514', 'check') };
          if (['generated_messages', 'outreach_history', 'follow_ups', 'enrollments'].includes(table)) {
            if (!store.leads.some((l) => l.id === row.lead_id && (this.admin || l.user_id === this.userId))) return { data: null, error: err('23503', 'fk') };
          }
          if (['enrollments', 'sequence_steps'].includes(table)) {
            if (!store.campaigns.some((c) => c.id === row.campaign_id && (this.admin || c.user_id === this.userId))) return { data: null, error: err('23503', 'fk') };
          }
          rows.push(row);
        }
        store[table].push(...rows);
        if (table === 'organisations') rows.forEach((o) => store.org_members.push({ id: randomUUID(), org_id: o.id, user_id: o.owner_id, role: 'owner', email: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }));
      } else if (this.op === 'update') {
        rows = this.matched();
        if (table === 'organisations' && !this.admin && ['plan', 'credits', 'plan_renews_at', 'owner_id'].some((k) => k in this.payload && this.payload[k] !== rows[0]?.[k])) return { data: null, error: err('42501', 'plan, credits and owner cannot be changed by the client') };
        for (const r of rows) {
          const next = { ...r, ...clone(this.payload), updated_at: new Date().toISOString() };
          if (uniqueViolation(table, next, r.id)) return { data: null, error: err('23505', 'duplicate') };
          if (checkViolation(table, next)) return { data: null, error: err('23514', 'check') };
        }
        rows.forEach((r) => Object.assign(r, clone(this.payload), { updated_at: new Date().toISOString() }));
      } else if (this.op === 'delete') {
        rows = this.matched();
        const ids = new Set(rows.map((r) => r.id));
        store[table] = store[table].filter((r) => !ids.has(r.id));
        if (table === 'leads') ids.forEach(cascadeLead);
        if (table === 'brain_conversations') ['brain_messages', 'brain_tasks', 'brain_events', 'brain_findings'].forEach((t) => { store[t] = store[t].filter((r) => !ids.has(r.conversation_id)); });
        if (table === 'events') ids.forEach(cascadeEvent);
        if (table === 'organisations') ['org_members', 'org_invites', 'workspaces', 'payments', 'credit_ledger'].forEach((t) => { store[t] = store[t].filter((r) => !ids.has(r.org_id)); });
        if (table === 'enrollments') store.generated_messages.forEach((r) => { if (ids.has(r.enrollment_id)) r.enrollment_id = null; });
        if (table === 'campaigns') {
          ['sequence_steps', 'enrollments'].forEach((t) => { store[t] = store[t].filter((r) => !ids.has(r.campaign_id)); });
          ['leads', 'generated_messages'].forEach((t) => store[t].forEach((r) => { if (ids.has(r.campaign_id)) r.campaign_id = null; }));
        }
      } else {
        rows = this.matched();
        if (this.orderBy) {
          const { c, asc } = this.orderBy;
          rows = [...rows].sort((a, b) => (a[c] > b[c] ? 1 : a[c] < b[c] ? -1 : 0) * (asc ? 1 : -1));
        }
        total = rows.length;
        if (this.rangeOpt) rows = rows.slice(this.rangeOpt[0], this.rangeOpt[1] + 1);
        if (this.max != null) rows = rows.slice(0, this.max);
      }
      if (total === null) total = rows.length;
      const count = this.countOpt ? total : null;
      if (this.head) return { data: null, count, error: null };
      rows = clone(rows);
      if (this.mode === 'single') {
        if (rows.length !== 1) return { data: null, error: err('PGRST116', 'expected one row') };
        return { data: rows[0], count, error: null };
      }
      if (this.mode === 'maybe') {
        if (rows.length > 1) return { data: null, error: err('PGRST116', 'multiple rows') };
        return { data: rows[0] || null, count, error: null };
      }
      return { data: rows, count, error: null };
    }
  }

  return {
    store,
    forUser: (userId) => ({ from: (table) => new Query(userId, table) }),
    admin: () => ({ from: (table) => new Query(null, table) }), // stands in for the service-role client
  };
}

module.exports = { createMemoryDb };
