// live search on the browse page (debounced) + select permalink on focus
(function () {
  var q = document.getElementById('q'), t;
  if (q && location.pathname === '/browse') q.addEventListener('input', function () {
    clearTimeout(t); t = setTimeout(function () { q.form.requestSubmit(); }, 500);
  });
  var p = document.querySelector('.perma');
  if (p) p.addEventListener('focus', function () { p.select(); });
  if (q && location.pathname === '/browse' && q.value) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
})();

// Stop double-submits: a slow response made people click twice and burn their rate limit.
(function () {
  document.addEventListener('submit', function (e) {
    var f = e.target;
    if (!/\/(register|login|settings|thread\/new)$/.test(new URL(f.action, location.href).pathname)) return;
    if (f.dataset.busy) { e.preventDefault(); return; }
    f.dataset.busy = '1';
    var b = f.querySelector('button:not(.lnk)');
    if (b) setTimeout(function () { b.disabled = true; b.textContent = 'Working...'; }, 0);
  }, true);
  addEventListener('pageshow', function (e) { if (e.persisted) location.reload(); });
})();
