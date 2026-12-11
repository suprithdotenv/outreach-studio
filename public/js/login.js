(async function () {
  const $ = (id) => document.getElementById(id);
  const err = (t) => { $('err').textContent = t || ''; };
  let cfg;
  try { cfg = await (await fetch('/api/config')).json(); } catch (e) { err('Cannot reach server.'); return; }

  if (cfg.devMode) {
    // Server has no Supabase credentials: in-memory dev mode, no real auth.
    localStorage.setItem('devToken', 'dev');
    location.replace('/');
    return;
  }
  localStorage.removeItem('devToken');
  // supabase-js persists the session (access + refresh token) in localStorage and refreshes it automatically.
  const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true } });
  const done = () => location.replace('/');

  const { data } = await sb.auth.getSession();
  if (data && data.session) return done();

  $('form').addEventListener('submit', async (e) => {
    e.preventDefault(); err('');
    const { data: d, error } = await sb.auth.signInWithPassword({ email: $('email').value, password: $('password').value });
    if (error) return err(error.message);
    done();
  });
  $('signup').addEventListener('click', async () => {
    err('');
    if (!$('form').reportValidity()) return;
    const { data: d, error } = await sb.auth.signUp({ email: $('email').value, password: $('password').value });
    if (error) return err(error.message);
    if (d.session) return done();
    $('msg').textContent = 'Account created. Check your email to confirm, then sign in.';
  });
})();
