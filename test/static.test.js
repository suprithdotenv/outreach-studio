const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const cp = require('child_process');
const pub = path.join(__dirname, '..', 'public');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const own = () => walk(pub).filter((f) => !f.includes(`${path.sep}vendor${path.sep}`));
const rel = (f) => path.relative(pub, f);

test('public JS files pass a syntax check (as ES modules)', () => {
  for (const f of own().filter((f) => f.endsWith('.js'))) {
    // theme.js is a classic script; everything else is a module. Parsing as a module accepts both.
    cp.execFileSync('node', ['--input-type=module', '--check'], { input: fs.readFileSync(f) });
  }
});

test('new frontend layout exists and the old one is gone', () => {
  for (const f of ['index.html', 'auth.html', 'app/index.html', 'app/main.js', 'app/router.js', 'app/api.js', 'app/ui.js', 'app/charts.js', 'app/store.js', 'landing/landing.js', 'js/theme.js', 'css/tokens.css', 'css/base.css', 'css/components.css', 'css/landing.css', 'css/app.css',
    ...['dashboard', 'leads', 'pipeline', 'campaigns', 'campaignEditor', 'queue', 'inbox', 'analytics', 'settings'].map((v) => `app/views/${v}.js`)]) assert.ok(fs.existsSync(path.join(pub, f)), `missing public/${f}`);
  for (const f of ['login.html', 'js/views.js', 'js/app.js', 'js/login.js']) assert.ok(!fs.existsSync(path.join(pub, f)), `old file still present: ${f}`);
});

test('CSP compatibility: no inline scripts, inline styles or event-handler attributes in HTML', () => {
  for (const f of own().filter((f) => f.endsWith('.html'))) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) { assert.match(m[1], /\bsrc=/, `${rel(f)}: inline <script>`); assert.equal(m[2].trim(), '', `${rel(f)}: script has a src and a body`); }
    assert.ok(!/\sstyle\s*=/i.test(src), `${rel(f)}: inline style attribute`);
    assert.ok(!/<style\b/i.test(src), `${rel(f)}: <style> element`);
    assert.ok(!/\son[a-z]+\s*=/i.test(src), `${rel(f)}: inline event handler attribute`);
  }
});

test('HTML only references files that exist, and every page is served', async () => {
  const { request, app } = require('./helpers');
  for (const f of own().filter((f) => f.endsWith('.html'))) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/(?:src|href)="(\/[^"#?]*)"/g)) {
      const t = m[1];
      if (t === '/' || t === '/app/') continue;
      assert.ok(fs.existsSync(path.join(pub, t)), `${rel(f)} references missing ${t}`);
    }
  }
  for (const p of ['/', '/auth.html', '/app/', '/css/tokens.css', '/app/main.js', '/landing/landing.js', '/favicon.svg']) {
    const r = await request(app).get(p); assert.equal(r.status, 200, p);
  }
  const csp = (await request(app).get('/')).headers['content-security-policy'];
  assert.match(csp, /script-src 'self'/); assert.match(csp, /style-src 'self'/);
});

test('user content is only rendered through escaping helpers (no raw innerHTML outside ui.js)', () => {
  for (const f of own().filter((f) => f.endsWith('.js'))) {
    const src = fs.readFileSync(f, 'utf8');
    if (rel(f) === path.join('app', 'ui.js') || rel(f) === path.join('js', 'icons.js')) continue; // the vetted sinks
    assert.ok(!/\.(innerHTML|outerHTML)\s*[+]?=/.test(src), `${rel(f)} assigns innerHTML directly; use setHTML(html\`...\`)`);
    assert.ok(!/insertAdjacentHTML|document\.write/.test(src), `${rel(f)} uses an unescaped HTML sink`);
  }
  const ui = fs.readFileSync(path.join(pub, 'app', 'ui.js'), 'utf8');
  assert.match(ui, /throw new Error\('setHTML requires html``/);
  assert.match(ui, /: esc\(v\)/); // html`` escapes every interpolation that is not already Safe
});

test('every /api path used in public/ has a server route', async () => {
  const { api } = require('./helpers');
  const src = own().filter((f) => /\.(js|html)$/.test(f)).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  const paths = new Set();
  const re = /['"`](\/(?:api\/)?(?:leads|campaigns|messages|followups|dashboard|config|health|analytics|queue|replies|settings|suppressions|enrollments|email)[^'"`\s]*)['"`]/g;
  for (const m of src.matchAll(re)) paths.add(m[1].replace(/^\/api/, '').replace(/\$\{[^}]*\}/g, '00000000-0000-4000-8000-000000000000').split('?')[0]);
  assert.ok(paths.size > 20, 'found paths: ' + [...paths]);
  for (const p of paths) {
    let known = false;
    for (const m of ['get', 'post', 'put', 'patch', 'del']) {
      const r = await api[m](p);
      if (!(r.status === 404 && r.body && r.body.error === 'Not found')) { known = true; break; }
    }
    assert.ok(known, `no route for ${p}`);
  }
});

test('dynamic action routes used by the UI exist', async () => {
  const { api } = require('./helpers');
  const Z = '00000000-0000-4000-8000-000000000000';
  for (const a of ['approve', 'reject', 'regenerate', 'validate', 'mark-sent', 'send']) {
    const r = await api.post(`/messages/${a === 'send' ? Z + '/send' : Z + '/' + a}`);
    assert.equal(r.status, 404); assert.equal(r.body.error, 'Message not found', a);
  }
  for (const a of ['mark-sent', 'skip']) assert.equal((await api.post(`/followups/${Z}/${a}`)).body.error, 'Follow-up not found', a);
  assert.equal((await api.patch(`/leads/${Z}/stage`, { stage: 'won' })).body.error, 'Lead not found');
  assert.equal((await api.post(`/leads/${Z}/replied`)).body.error, 'Lead not found');
  assert.equal((await api.get(`/leads/${Z}/timeline`)).body.error, 'Lead not found');
  for (const a of ['launch', 'pause', 'generate', 'enroll']) assert.equal((await api.post(`/campaigns/${Z}/${a}`)).body.error, 'Campaign not found', a);
  assert.equal((await api.get(`/campaigns/${Z}/steps`)).body.error, 'Campaign not found');
  assert.equal((await api.post(`/enrollments/${Z}/stop`)).body.error, 'Enrollment not found');
  assert.equal((await api.del(`/suppressions/${Z}`)).body.error, 'Suppression not found');
});
