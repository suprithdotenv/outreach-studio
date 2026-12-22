// The dashboard used to live at /app/. Old bookmarks and server links (#/queue, #/settings?gmail=...) go to the studio.
// Classic script, loaded in <head>, so it runs before the assistant starts.
(function () {
  function go() { if (location.hash.indexOf('#/') === 0) location.replace('/app/studio.html' + location.hash); }
  go();
  window.addEventListener('hashchange', go);
})();
