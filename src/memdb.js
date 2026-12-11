// DEV MODE ONLY: tiny in-memory stand-in for the subset of the supabase-js query
// builder used by this app. Data is lost on restart. Not used when Supabase env vars are set.
const { randomUUID } = require('crypto');

const TABLES = ['profiles', 'leads', 'campaigns', 'generated_messages', 'outreach_history', 'follow_ups', 'sequence_steps', 'enrollments', 'suppressions'];

const DEFAULTS = {
  leads: () => ({ status: 'new', lead_score: 0, campaign_id: null, email: null, company: null, job_title: null, linkedin_url: null, industry: null, location: null, pipeline_stage: 'new', position: 0, source: 'manual', unsubscribed_at: null, notes: null, tags: [] }),
  campaigns: () => ({ industry: null, company_type: null, job_title: null, location: null, icp_description: null, offer: null, status: 'draft', send_window_start: null, send_window_end: null }),
  generated_messages: () => ({ approval_status: 'pending', campaign_id: null, subject: null, sent_at: null, issues: [], step_no: 1, enrollment_id: null, send_status: 'none', provider_message_id: null, error: null }),
  sequence_steps: () => ({ delay_days: 0, subject_hint: null, body_hint: null }),
  enrollments: () => ({ status: 'active', current_step: 1, next_send_at: null, last_sent_at: null }),
  suppressions: () => ({ reason: 'do_not_contact' }),
  outreach_history: () => ({ message_id: null }),
  follow_ups: () => ({ status: 'pending', message_id: null }),
  profiles: () => ({ sender_name: null, sender_email: null, reply_to: null, signature: null, daily_limit: 30, timezone: 'UTC', physical_address: null, onboarding_done: false }),
};

function createMemoryDb() {
  const store = {};
  TABLES.forEach((t) => { store[t] = []; });
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const err = (code, message) => ({ code, message });

  function uniqueViolation(table, candidate, ignoreId) {
    if (table === 'profiles') return false;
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
    if (table === 'suppressions') return others.some((r) => r.email.toLowerCase() === candidate.email.toLowerCase());
    return false;
  }

  function cascadeLead(leadId) {
    ['generated_messages', 'outreach_history', 'follow_ups', 'enrollments'].forEach((t) => {
      store[t] = store[t].filter((r) => r.lead_id !== leadId);
    });
  }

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

    owns(r) {
      if (this.admin) return true;
      return (this.table === 'profiles' ? r.id : r.user_id) === this.userId;
    }

    matched() {
      return store[this.table].filter((r) => this.owns(r) && this.filters.every((f) => f(r)));
    }

    run() {
      const { table } = this;
      let rows; let total = null;
      if (this.op === 'upsert') { // existing row with the same conflict key (same owner) is updated, else inserted
        rows = [];
        for (const item of Array.isArray(this.payload) ? this.payload : [this.payload]) {
          const hit = store[table].find((r) => this.owns(r) && this.conflict.every((k) => r[k] === item[k]));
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
          if (!this.admin && (table === 'profiles' ? row.id !== this.userId : row.user_id !== this.userId)) return { data: null, error: err('42501', 'RLS violation') };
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
      } else if (this.op === 'update') {
        rows = this.matched();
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
