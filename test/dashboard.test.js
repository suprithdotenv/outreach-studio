const { test } = require('node:test');
const assert = require('node:assert');
const { api, mkLead, mkMsg, sendMsg } = require('./helpers');

test('dashboard counts match data', async () => {
  const z = (await api.get('/dashboard')).body;
  const base = { pending_review: 0, active_enrollments: 0, emails_sent: 0, replies: 0 };
  assert.deepEqual(z, { leads: 0, qualified: 0, messages_generated: 0, approved: 0, sent: 0, followups_pending: 0, ...base });
  const a = await mkLead(); const b = await mkLead(); const c = await mkLead();
  await api.put(`/leads/${a.id}`, { status: 'qualified' });
  await mkMsg(b);                       // pending
  const mc = await mkMsg(c);
  await api.post(`/messages/${mc.id}/approve`); // approved
  const d = await mkLead(); await sendMsg(d);   // sent
  await api.post('/followups/generate', { lead_id: d.id });
  const r = (await api.get('/dashboard')).body;
  assert.deepEqual(r, { leads: 4, qualified: 1, messages_generated: 3, approved: 1, sent: 1, followups_pending: 1, ...base, pending_review: 1 });
});
