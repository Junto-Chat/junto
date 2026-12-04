/* global window, document, matchMedia */
// Runs before the app (render-blocking, tiny) so the page never flashes the wrong theme.
// Mirrors src/lib/theme.ts: localStorage "junto.theme" = light | dark | system (default).
(function () {
  var pref = 'system';
  try {
    pref = localStorage.getItem('junto.theme') || 'system';
  } catch {
    // storage blocked: follow the system
  }
  var dark =
    pref === 'dark' ||
    (pref !== 'light' && window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
})();
