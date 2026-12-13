// Force dev mode (in-memory db) and template LLM before the app loads.
process.env.DEV_MODE = '1';
process.env.SUPABASE_URL = '';
process.env.SUPABASE_ANON_KEY = '';
process.env.ANTHROPIC_API_KEY = '';
process.env.RESEND_API_KEY = '';
process.env.RESEND_FROM_EMAIL = 'outreach@mail.reachwise.test';
process.env.CRON_SECRET = 'test-cron-secret';
process.env.RATE_LIMIT_MAX = '100000';
process.env.STORAGE_DIR = require('path').join(require('os').tmpdir(), 'reachwise-test-storage-' + process.pid);
process.env.WORKER_MANUAL = '1'; // tests drain the research queue themselves
const request = require('supertest');
const app = require('../src/server');

const AUTH = { Authorization: 'Bearer test-token' };
const api = {
  get: (p) => request(app).get(`/api${p}`).set(AUTH),
  post: (p, b) => request(app).post(`/api${p}`).set(AUTH).send(b || {}),
  put: (p, b) => request(app).put(`/api${p}`).set(AUTH).send(b || {}),
  del: (p) => request(app).delete(`/api${p}`).set(AUTH),
  patch: (p, b) => request(app).patch(`/api${p}`).set(AUTH).send(b || {}),
};
let n = 0;
const uniq = () => `${Date.now()}${++n}`;
async function mkLead(over = {}) {
  const r = await api.post('/leads', { name: 'Ada Lovelace', email: `a${uniq()}@example.com`, company: 'Acme', job_title: 'CTO', ...over });
  if (r.status !== 201) throw new Error('mkLead failed: ' + JSON.stringify(r.body));
  return r.body;
}
async function mkMsg(lead, channel = 'linkedin') {
  const r = await api.post('/messages/generate', { lead_id: lead.id, channel });
  if (r.status !== 201) throw new Error('mkMsg failed: ' + JSON.stringify(r.body));
  return r.body;
}
async function sendMsg(lead, channel = 'linkedin') {
  const m = await mkMsg(lead, channel);
  await api.post(`/messages/${m.id}/approve`);
  const r = await api.post(`/messages/${m.id}/mark-sent`);
  if (r.status !== 200) throw new Error('send failed: ' + JSON.stringify(r.body));
  return r.body;
}
// Acts as another dev-mode user (X-Dev-User) to test team access and isolation.
const as = (who, email) => { const H = { ...AUTH, 'X-Dev-User': who, ...(email ? { 'X-Dev-Email': email } : {}) }; return {
  get: (p) => request(app).get(`/api${p}`).set(H), post: (p, b) => request(app).post(`/api${p}`).set(H).send(b || {}),
  put: (p, b) => request(app).put(`/api${p}`).set(H).send(b || {}), patch: (p, b) => request(app).patch(`/api${p}`).set(H).send(b || {}),
  del: (p) => request(app).delete(`/api${p}`).set(H) }; };
module.exports = { as, app, request, api, AUTH, mkLead, mkMsg, sendMsg, uniq };
