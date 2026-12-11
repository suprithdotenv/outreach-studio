const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const cp = require('child_process');
const pub = path.join(__dirname, '..', 'public');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));

test('public JS files pass node --check', () => {
  for (const f of walk(pub).filter((f) => f.endsWith('.js'))) cp.execFileSync('node', ['--check', f]);
});

test('every /api path used in public/ has a server route', async () => {
  const { api } = require('./helpers');
  const src = walk(pub).filter((f) => /\.(js|html)$/.test(f)).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  const paths = new Set();
  for (const m of src.matchAll(/['"`](\/(?:api\/)?(?:leads|campaigns|messages|followups|dashboard|config|health)[^'"`]*)['"`]/g)) paths.add(m[1].replace(/^\/api/, '').replace(/\$\{[^}]*\}/g, '00000000-0000-4000-8000-000000000000').split('?')[0]);
  assert.ok(paths.size > 5, 'found paths: ' + [...paths]);
  const Z = '00000000-0000-4000-8000-000000000000';
  for (const p of paths) {
    if (p.endsWith(`/${Z}/${Z}`)) continue; // dynamic action segment, checked below
    const r = await api.get(p);
    // GET may be 404 for a valid POST-only route; retry with POST to distinguish unknown route
    if (r.status === 404 && r.body.error === 'Not found') {
      const r2 = await api.post(p, {});
      assert.notEqual(r2.body.error, 'Not found', `no route for ${p}`);
    }
  }
});

test('dynamic action routes used by the UI exist', async () => {
  const { api } = require('./helpers');
  const Z = '00000000-0000-4000-8000-000000000000';
  for (const a of ['approve', 'reject', 'regenerate', 'validate', 'mark-sent']) {
    const r = await api.post(`/messages/${Z}/${a}`);
    assert.equal(r.status, 404); assert.equal(r.body.error, 'Message not found', a);
  }
  for (const a of ['mark-sent', 'skip']) {
    const r = await api.post(`/followups/${Z}/${a}`);
    assert.equal(r.body.error, 'Follow-up not found', a);
  }
});
