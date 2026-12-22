#!/usr/bin/env node
// Baseline model: logistic regression (plain gradient descent, no dependencies) predicting P(reply) from the scoring features, compared with
// the current rule-based score. This is a baseline for measuring, not a deployed model; no fine-tuning of language models happens here.
//   node scripts/ml/train_baseline.js [dataset.csv] [--target=replied|yes]
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2); const file = args.find((a) => !a.startsWith('--')) || path.join(__dirname, 'dataset.csv');
const target = (args.find((a) => a.startsWith('--target=')) || '--target=replied').split('=')[1];
const parse = (text) => { const [h, ...ls] = text.trim().split('\n'); const cols = h.split(','); return ls.map((l) => Object.fromEntries(JSON.parse('[' + l + ']').map((v, i) => [cols[i], v]))); };
const sigmoid = (z) => 1 / (1 + Math.exp(-z));

function train(X, y, { epochs = 400, lr = 0.1, l2 = 0.01 } = {}) {
  const d = X[0].length; let w = new Array(d).fill(0); let b = 0;
  for (let e = 0; e < epochs; e++) {
    const gw = new Array(d).fill(0); let gb = 0;
    for (let i = 0; i < X.length; i++) { const p = sigmoid(X[i].reduce((s, v, j) => s + v * w[j], b)); const err = p - y[i]; for (let j = 0; j < d; j++) gw[j] += err * X[i][j]; gb += err; }
    for (let j = 0; j < d; j++) w[j] -= lr * (gw[j] / X.length + l2 * w[j]); b -= lr * gb / X.length;
  }
  return { w, b };
}
const predict = (m, x) => sigmoid(x.reduce((s, v, j) => s + v * m.w[j], m.b));
// Area under the ROC curve (rank-based); 0.5 = random.
function auc(scores, y) { const pairs = scores.map((s, i) => [s, y[i]]).sort((a, b) => a[0] - b[0]); let rank = 0; let sumPos = 0; let pos = 0; pairs.forEach(([, t], i) => { if (t) { sumPos += i + 1; pos++; } }); const neg = pairs.length - pos; return pos && neg ? (sumPos - pos * (pos + 1) / 2) / (pos * neg) : null; }

function run(rows, tgt = target) {
  const feats = Object.keys(rows[0]).filter((k) => !['segment', 'model_version', 'replied', 'yes', 'amount_raised', 'ask_max'].includes(k));
  const mean = Object.fromEntries(feats.map((k) => [k, rows.reduce((s, r) => s + (Number(r[k]) || 0), 0) / rows.length]));
  const sd = Object.fromEntries(feats.map((k) => [k, Math.sqrt(rows.reduce((s, r) => s + ((Number(r[k]) || 0) - mean[k]) ** 2, 0) / rows.length) || 1]));
  const vec = (r) => feats.map((k) => ((Number(r[k]) || mean[k]) - mean[k]) / sd[k]);
  const idx = rows.map((_, i) => i).sort((a, b) => ((a * 2654435761) % 997) - ((b * 2654435761) % 997)); // deterministic shuffle
  const cut = Math.floor(idx.length * 0.7); const tr = idx.slice(0, cut).map((i) => rows[i]); const te = idx.slice(cut).map((i) => rows[i]);
  const y = (r) => Number(r[tgt]); const m = train(tr.map(vec), tr.map(y));
  const scores = te.map((r) => predict(m, vec(r))); const base = te.map((r) => Number(r.willingness || 0) * 0.5 + Number(r.reply || 0) * 0.5); // current rule-based signal
  return { rows: rows.length, train: tr.length, test: te.length, positives: rows.filter((r) => y(r)).length, auc_model: auc(scores, te.map(y)), auc_rules: auc(base, te.map(y)), top_features: feats.map((k, j) => [k, m.w[j]]).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 5) };
}
if (require.main === module) {
  if (!fs.existsSync(file)) { console.error(`No dataset at ${file}. Run: node scripts/ml/export_dataset.js`); process.exit(1); }
  const rows = parse(fs.readFileSync(file, 'utf8')); if (rows.length < 30) { console.error(`Only ${rows.length} rows: too few to train a meaningful model (want at least a few hundred, with both replies and non-replies).`); process.exit(2); }
  const r = run(rows); console.log(JSON.stringify(r, null, 2));
  if (r.auc_model != null && r.auc_rules != null) console.log(r.auc_model > r.auc_rules + 0.02 ? 'The model beats the rule-based score on held-out data.' : 'The model does not clearly beat the rule-based score yet. Collect more outcomes before replacing the rules.');
}
module.exports = { run, train, predict, auc, parse };
