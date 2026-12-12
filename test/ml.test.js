const test = require('node:test');
const assert = require('node:assert/strict');
process.env.RESEARCH_MOCK = '1'; process.env.GMAIL_MOCK = '1';
const { as, uniq } = require('./helpers');
const worker = require('../src/services/research/worker');
const { getMemDb } = require('../src/middleware/auth');
const exporter = require('../scripts/ml/export_dataset');
const trainer = require('../scripts/ml/train_baseline');
const metrics = require('../src/services/metrics');

test('admin metrics: only admins; funnel numbers come from the deal records', async () => {
  const u = as('mu' + uniq()); await u.post('/billing/dev-plan', { plan: 'fest' });
  const ev = (await u.post('/events', {})).body.event; await u.patch(`/events/${ev.id}`, { name: 'E', city: 'Bangalore', target_amount: 40000 });
  await u.post(`/events/${ev.id}/discover`, { count: 4 }); await worker.drain();
  const ps = (await u.get(`/events/${ev.id}/prospects`)).body;
  await u.patch(`/events/${ev.id}/deals/${ps[0].id}`, { stage: 'contacted' }); await u.patch(`/events/${ev.id}/deals/${ps[1].id}`, { stage: 'contacted' });
  await u.patch(`/events/${ev.id}/deals/${ps[1].id}`, { stage: 'confirmed', amount: 9000 });
  assert.equal((await u.get('/admin/metrics')).status, 403);
  const { request, app } = require('./helpers'); // default dev user is the admin
  const m = (await require('./helpers').api.get('/admin/metrics')).body; assert.equal(m.totals.raised >= 9000, true); assert.ok(m.by_tier.length); assert.ok(m.event_counts.scored >= 4); assert.ok(m.event_counts.confirmed >= 1);
  const rows = await exporter.rows(getMemDb().admin()); assert.ok(rows.length >= 2); assert.ok(rows.every((r) => !('name' in r) && !('email' in r))); assert.ok(rows.some((r) => r.yes === 1 && r.amount_raised === 9000));
});

test('metrics and baseline trainer on synthetic data', () => {
  const f = metrics.funnel([{ deal_stage: 'contacted' }, { deal_stage: 'replied' }, { deal_stage: 'paid', deal_amount: 5000 }, { deal_stage: 'researched' }]);
  assert.deepEqual([f.contacted, f.replied, f.yes, f.raised, f.reply_rate], [3, 2, 1, 5000, 66.7]);
  const rows = []; let s = 7; const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  for (let i = 0; i < 300; i++) { const will = Math.round(rnd() * 100); const reply = Math.round(rnd() * 100); rows.push({ capacity: 50, willingness: will, audience_overlap: 50, proximity: 50, reach: 50, timing: 50, reply, amount: 5000, evidence_n: 2, tier_micro: 1, route_email: 1, segment: 'club', model_version: 'x', ask_max: 5000, replied: rnd() < (will * 0.6 + reply * 0.4) / 100 ? 1 : 0, yes: 0, amount_raised: 0 }); }
  const r = trainer.run(rows, 'replied'); assert.ok(r.auc_model > 0.6, 'learns the signal: ' + r.auc_model); assert.equal(r.train + r.test, 300);
  assert.equal(trainer.auc([1, 2, 3, 4], [0, 0, 1, 1]), 1);
});
