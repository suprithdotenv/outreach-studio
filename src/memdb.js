// DEV MODE ONLY: tiny in-memory stand-in for the subset of the supabase-js query
// builder used by this app. Data is lost on restart. Not used when Supabase env vars are set.
const { randomUUID } = require('crypto');

const TABLES = ['profiles', 'leads', 'campaigns', 'generated_messages', 'outreach_history', 'follow_ups'];

const DEFAULTS = {
  leads: () => ({ status: 'new', lead_score: 0, campaign_id: null, email: null, company: null, job_title: null, linkedin_url: null, industry: null, location: null }),
  campaigns: () => ({ industry: null, company_type: null, job_title: null, location: null, icp_description: null, offer: null }),
  generated_messages: () => ({ approval_status: 'pending', campaign_id: null, subject: null, sent_at: null, issues: [] }),
  outreach_history: () => ({ message_id: null }),
  follow_ups: () => ({ status: 'pending', message_id: null }),
  profiles: () => ({}),
};

function createMemoryDb() {
  const store = {};
  TABLES.forEach((t) => { store[t] = []; });
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const err = (code, message) => ({ code, message });

  function uniqueViolation(table, candidate, ignoreId) {
    const others = store[table].filter((r) => r.id !== ignoreId && r.user_id === candidate.user_id);
    if (table === 'leads' && candidate.email) {
      return others.some((r) => r.email && r.email.toLowerCase() === candidate.email.toLowerCase());
    }
    if (table === 'generated_messages' && candidate.approval_status !== 'rejected') {
      return others.some((r) => r.lead_id === candidate.lead_id && r.channel === candidate.channel && r.approval_status !== 'rejected');
    }
    return false;
  }

  function cascadeLead(leadId) {
    ['generated_messages', 'outreach_history', 'follow_ups'].forEach((t) => {
      store[t] = store[t].filter((r) => r.lead_id !== leadId);
    });
  }

  class Query {
    constructor(userId, table) {
      this.userId = userId; this.table = table; this.op = 'select';
      this.filters = []; this.payload = null; this.orderBy = null; this.max = null;
      this.mode = 'many'; this.countOpt = null; this.head = false;
    }
    select(_cols, opts = {}) { this.countOpt = opts.count || null; this.head = !!opts.head; return this; }
    insert(rows) { this.op = 'insert'; this.payload = rows; return this; }
    update(patch) { this.op = 'update'; this.payload = patch; return this; }
    delete() { this.op = 'delete'; return this; }
    eq(c, v) { this.filters.push((r) => r[c] === v); return this; }
    neq(c, v) { this.filters.push((r) => r[c] !== v); return this; }
    in(c, vs) { this.filters.push((r) => vs.includes(r[c])); return this; }
    is(c, v) { this.filters.push((r) => (v === null ? r[c] == null : r[c] === v)); return this; }
    order(c, o = {}) { this.orderBy = { c, asc: o.ascending !== false }; return this; }
    limit(n) { this.max = n; return this; }
    single() { this.mode = 'single'; return this; }
    maybeSingle() { this.mode = 'maybe'; return this; }
    then(resolve, reject) { return Promise.resolve(this.run()).then(resolve, reject); }

    matched() {
      return store[this.table].filter((r) => r.user_id === this.userId && this.filters.every((f) => f(r)));
    }

    run() {
      const { table } = this;
      let rows;
      if (this.op === 'insert') {
        const items = Array.isArray(this.payload) ? this.payload : [this.payload];
        rows = [];
        for (const item of items) {
          const now = new Date().toISOString();
          const row = { id: randomUUID(), created_at: now, updated_at: now, ...DEFAULTS[table](), ...clone(item) };
          if (table !== 'profiles' && row.user_id !== this.userId) return { data: null, error: err('42501', 'RLS violation') };
          if (uniqueViolation(table, row)) return { data: null, error: err('23505', 'duplicate') };
          if (table === 'generated_messages' || table === 'outreach_history' || table === 'follow_ups') {
            if (!store.leads.some((l) => l.id === row.lead_id && l.user_id === this.userId)) return { data: null, error: err('23503', 'fk') };
          }
          rows.push(row);
        }
        store[table].push(...rows);
      } else if (this.op === 'update') {
        rows = this.matched();
        for (const r of rows) {
          const next = { ...r, ...clone(this.payload), updated_at: new Date().toISOString() };
          if (uniqueViolation(table, next, r.id)) return { data: null, error: err('23505', 'duplicate') };
        }
        rows.forEach((r) => Object.assign(r, clone(this.payload), { updated_at: new Date().toISOString() }));
      } else if (this.op === 'delete') {
        rows = this.matched();
        const ids = new Set(rows.map((r) => r.id));
        store[table] = store[table].filter((r) => !ids.has(r.id));
        if (table === 'leads') ids.forEach(cascadeLead);
        if (table === 'campaigns') {
          ['leads', 'generated_messages'].forEach((t) => store[t].forEach((r) => { if (ids.has(r.campaign_id)) r.campaign_id = null; }));
        }
      } else {
        rows = this.matched();
        if (this.orderBy) {
          const { c, asc } = this.orderBy;
          rows = [...rows].sort((a, b) => (a[c] > b[c] ? 1 : a[c] < b[c] ? -1 : 0) * (asc ? 1 : -1));
        }
        if (this.max != null) rows = rows.slice(0, this.max);
      }
      const count = this.countOpt ? rows.length : null;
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

  return { store, forUser: (userId) => ({ from: (table) => new Query(userId, table) }) };
}

module.exports = { createMemoryDb };
