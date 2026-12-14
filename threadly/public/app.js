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
