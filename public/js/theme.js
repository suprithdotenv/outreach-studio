// Applies the saved/system theme before first paint (loaded synchronously in <head>) and wires [data-theme-toggle] buttons.
(function () {
  var KEY = 'rw-theme';
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function saved() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function resolve() { return saved() || (mq && mq.matches ? 'dark' : 'light'); }
  function apply(t) { document.documentElement.setAttribute('data-theme', t); var m = document.querySelector('meta[name="theme-color"]'); if (m) m.setAttribute('content', t === 'dark' ? '#0A0E1A' : '#F6F7FB'); }
  apply(resolve());
  if (mq && mq.addEventListener) mq.addEventListener('change', function () { if (!saved()) apply(resolve()); });
  window.rwTheme = {
    get: function () { return document.documentElement.getAttribute('data-theme'); },
    set: function (t) { try { localStorage.setItem(KEY, t); } catch (e) { /* ignore */ } apply(t); document.dispatchEvent(new CustomEvent('themechange', { detail: t, bubbles: true })); },
    toggle: function () { this.set(this.get() === 'dark' ? 'light' : 'dark'); },
  };
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-theme-toggle]');
    if (b) window.rwTheme.toggle();
  });
})();
