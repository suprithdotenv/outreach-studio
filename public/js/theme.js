// Reachwise ships a single light theme. This tiny script pins data-theme="light" and clears any old dark-mode preference.
(function () {
  try { localStorage.removeItem('rw-theme'); } catch (e) { /* ignore */ }
  document.documentElement.setAttribute('data-theme', 'light');
  window.rwTheme = { get: function () { return 'light'; } };
})();
