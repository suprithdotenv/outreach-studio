(function () {
  const view = document.getElementById('view');

  async function route() {
    const name = (location.hash.replace(/^#\//, '') || 'dashboard');
    const fn = Views[name] || Views.dashboard;
    document.querySelectorAll('#nav a').forEach((a) => { const on = a.dataset.route === name; a.classList.toggle('active', on); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    view.innerHTML = '<div class="loading" role="status">Loading...</div>';
    try { await fn(view); } catch (e) {
      view.innerHTML = `<div class="card" role="alert"><strong class="error">Could not load this page.</strong><div>${esc(e.message)}</div><button class="btn retry" id="retry">Try again</button></div>`;
      view.querySelector('#retry').onclick = route;
    }
  }
  window.rerender = route;

  document.getElementById('logout').onclick = () => signOut();
  window.addEventListener('hashchange', route);

  fetch('/api/config').then((r) => r.json()).then((c) => {
    const parts = [];
    if (c.devMode) parts.push('<strong>Dev mode:</strong> Supabase is not configured. Data is in memory and there is no real authentication.');
    if (c.llmProvider !== 'anthropic') parts.push('<strong>Template mode:</strong> no ANTHROPIC_API_KEY set. Messages come from fixed templates, not AI.');
    document.getElementById('banner').innerHTML = parts.map((p) => `<div class="notice">${p}</div>`).join('');
  }).catch(() => {});

  route();
})();
