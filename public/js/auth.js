// Sign in / sign up via Supabase Auth. The session (access + refresh token) is persisted and auto-refreshed by supabase-js;
// the app's api client retries once with a refreshed token on 401.
import { hydrateIcons } from '/js/icons.js';
hydrateIcons();
const $ = (id) => document.getElementById(id);
let mode = location.hash === '#signup' ? 'signup' : 'signin';
let sb = null, cfg = null;

const setErr = (t) => { const e = $('err'); e.textContent = t || ''; e.classList.toggle('hide', !t); if (t) { $('form').classList.remove('shake'); void $('form').offsetWidth; $('form').classList.add('shake'); } };
function strength(p) { let s = 0; if (p.length >= 8) s++; if (/[A-Z]/.test(p) && /[a-z]/.test(p)) s++; if (/\d/.test(p)) s++; if (/[^A-Za-z0-9]/.test(p) || p.length >= 14) s++; return p ? Math.max(1, s) : 0; }
function render() {
  const up = mode === 'signup';
  $('ttl').textContent = up ? 'Create your account' : 'Welcome back';
  $('sub').textContent = up ? 'Start drafting safe, personalized outreach in minutes.' : 'Sign in to review drafts, run sequences and track replies.';
  $('submit').textContent = up ? 'Create account' : 'Sign in';
  $('password').setAttribute('autocomplete', up ? 'new-password' : 'current-password');
  $('meter').classList.toggle('hide', !up);
  $('switch').replaceChildren();
  const b = document.createElement('button'); b.type = 'button'; b.textContent = up ? 'Sign in' : 'Create an account'; b.id = 'swap';
  $('switch').append(up ? 'Already have an account? ' : 'New to Reachwise? ', b);
  b.addEventListener('click', () => { mode = up ? 'signin' : 'signup'; history.replaceState(null, '', mode === 'signup' ? '#signup' : location.pathname); setErr(''); render(); $('email').focus(); });
  document.title = (up ? 'Create account' : 'Sign in') + ' - Reachwise';
}
function busy(on) { const s = $('submit'); s.disabled = on; s.setAttribute('aria-busy', String(on)); }

(async function init() {
  try { cfg = await (await fetch('/api/config')).json(); } catch (e) { setErr('Cannot reach the server. Check your connection and refresh.'); return; }
  render();
  if (cfg.devMode) {
    // Server has no Supabase credentials: in-memory dev mode, no real auth.
    localStorage.setItem('devToken', 'dev');
    $('form').replaceChildren();
    $('sub').textContent = 'Local development mode: no account needed.';
    const a = document.createElement('a'); a.className = 'btn btn-primary btn-lg'; a.href = '/app/'; a.textContent = 'Open the app';
    $('form').append(a); $('switch').classList.add('hide'); $('form').classList.remove('hide');
    setTimeout(() => location.replace('/app/'), 700);
    return;
  }
  localStorage.removeItem('devToken');
  if (!cfg.supabaseUrl) { setErr('Sign-in is not configured on this server.'); busy(true); return; }
  sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true } });
  const { data } = await sb.auth.getSession();
  if (data && data.session) { location.replace('/app/'); return; }

  $('password').addEventListener('input', (e) => { $('meter').dataset.s = String(strength(e.target.value)); $('e-pw').textContent = ''; });
  $('email').addEventListener('input', () => { $('e-email').textContent = ''; });
  $('pw-toggle').addEventListener('click', (e) => {
    const show = $('password').type === 'password';
    $('password').type = show ? 'text' : 'password'; e.target.textContent = show ? 'Hide' : 'Show'; e.target.setAttribute('aria-pressed', String(show)); e.target.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  });
  $('form').addEventListener('submit', async (e) => {
    e.preventDefault(); setErr(''); $('ok').classList.add('hide');
    const email = $('email').value.trim(), password = $('password').value;
    let bad = false;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { $('e-email').textContent = 'Enter a valid email address.'; bad = true; }
    if (password.length < 6) { $('e-pw').textContent = 'Password must be at least 6 characters.'; bad = true; }
    if (bad) { $('form').classList.remove('shake'); void $('form').offsetWidth; $('form').classList.add('shake'); return; }
    busy(true);
    try {
      if (mode === 'signin') {
        const { error } = await sb.auth.signInWithPassword({ email, password });
        if (error) throw error;
        location.replace('/app/');
      } else {
        const { data: d, error } = await sb.auth.signUp({ email, password });
        if (error) throw error;
        if (d.session) { location.replace('/app/'); return; }
        $('ok-msg').textContent = 'Account created. Check your email to confirm your address, then sign in.';
        $('ok').classList.remove('hide'); mode = 'signin'; render();
      }
    } catch (x) { setErr(x.message || 'Something went wrong. Try again.'); } finally { busy(false); }
  });
})();
