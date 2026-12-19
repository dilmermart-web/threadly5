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
    var vi = f.querySelector('input[name=video]');
    if (vi && vi.files.length && vi.dataset.ok !== '1') { e.preventDefault(); alert('*** HOLD ON ***\n\nStill checking your tape. Try again in a second.'); return; }
    f.dataset.busy = '1';
    var b = f.querySelector('button:not(.lnk)');
    if (b) setTimeout(function () { b.disabled = true; b.textContent = 'Working...'; }, 0);
  }, true);
  addEventListener('pageshow', function (e) { if (e.persisted) location.reload(); });
})();

// ---- Retro tape check: read the video's metadata BEFORE upload; reject > 90 s or > 12 MB; fill duration_sec;
//      and, when no poster was picked, grab a frame from the clip to use as the thumbnail ----
(function () {
  var v = document.querySelector('input[type=file][name=video]'); if (!v) return;
  var f = v.form, dur = f.querySelector('input[name=duration_sec]'), p = f.querySelector('input[name=poster]');
  var auto = false; // true while the poster in the form was generated automatically
  function clearAuto() { if (auto && p) p.value = ''; auto = false; }
  function reject(msg) { clearAuto(); v.value = ''; v.dataset.ok = ''; dur.value = ''; alert('*** TAPE REJECTED ***\n\n' + msg); }
  // Draw one frame of the clip onto a canvas and put it in the poster field. Any failure just means "no poster" (film-strip icon).
  function makePoster(el, done) {
    var finished = false, timer;
    function end() { if (finished) return; finished = true; clearTimeout(timer); done(); }
    try {
      if (!p || p.files.length || !window.DataTransfer || !el.videoWidth) return end();
      timer = setTimeout(end, 4000);
      el.onseeked = function () {
        try {
          var w = Math.min(480, el.videoWidth), h = Math.round(w * el.videoHeight / el.videoWidth);
          var c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').drawImage(el, 0, 0, w, h);
          c.toBlob(function (b) {
            try {
              if (b && b.size < 1000000 && !p.files.length && v.files.length) {
                var dt = new DataTransfer(); dt.items.add(new File([b], 'poster.jpg', { type: 'image/jpeg' })); p.files = dt.files; auto = true;
              }
            } catch (e) {}
            end();
          }, 'image/jpeg', 0.82);
        } catch (e) { end(); }
      };
      el.currentTime = Math.min(2, el.duration / 2);
    } catch (e) { end(); }
  }
  v.addEventListener('change', function () {
    clearAuto(); v.dataset.ok = ''; dur.value = ''; var file = v.files[0]; if (!file) return;
    if (!/^video\/(mp4|webm)$/.test(file.type)) return reject('Only MP4 or WEBM tapes fit in the deck.');
    if (file.size > 12 * 1024 * 1024) return reject('This clip is ' + (file.size / 1048576).toFixed(1) + ' MB. The limit is 12 MB.');
    var el = document.createElement('video'), url = URL.createObjectURL(file);
    el.preload = 'auto'; el.muted = true; el.playsInline = true;
    el.onloadedmetadata = function () {
      var s = el.duration;
      if (!isFinite(s) || s <= 0) { URL.revokeObjectURL(url); return reject("Couldn't read this clip's length. Try another file."); }
      if (s > 90.5) { URL.revokeObjectURL(url); return reject('This clip is ' + Math.round(s) + ' seconds. The limit is 90 seconds (1:30).'); }
      dur.value = Math.max(1, Math.min(90, Math.round(s)));
      makePoster(el, function () { URL.revokeObjectURL(url); v.dataset.ok = '1'; }); // form unlocks once the check (and poster grab) is done
    };
    el.onerror = function () { URL.revokeObjectURL(url); reject("This browser can't play that file. Try an MP4 (H.264) or WEBM."); };
    el.src = url;
  });
  if (p) p.addEventListener('change', function () {
    auto = false; // the user picked their own poster
    if (p.files[0] && p.files[0].size > 1048576) { p.value = ''; alert('*** POSTER TOO BIG ***\n\nPoster thumbnails must be under 1 MB.'); }
  });
})();

// ---- Retro player skin ----
(function () {
  var k = document.getElementById('kt'); if (!k) return;
  var v = k.querySelector('video'), $ = function (s) { return k.querySelector(s); };
  var play = $('.kt-play'), big = $('.kt-big'), scrub = $('.kt-scrub'), fill = $('.kt-fill'), time = $('.kt-time'), mute = $('.kt-mute'), vol = $('.kt-vol'), fs = $('.kt-fs');
  var total = +k.dataset.dur || 0;
  function mss(s) { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2); }
  function dur() { return isFinite(v.duration) && v.duration > 0 ? v.duration : total; }
  function ui() {
    var d = dur(); fill.style.width = d ? Math.min(100, v.currentTime / d * 100) + '%' : '0';
    time.textContent = mss(v.currentTime) + ' / ' + mss(d); play.textContent = v.paused ? '▶' : '❚❚';
    big.hidden = !v.paused; mute.textContent = (v.muted || v.volume === 0) ? '🔇' : '🔊';
  }
  function toggle() { if (v.paused) { var p = v.play(); if (p && p.catch) p.catch(function () {}); } else v.pause(); }
  ['timeupdate', 'loadedmetadata', 'durationchange', 'play', 'pause', 'ended', 'volumechange'].forEach(function (e) { v.addEventListener(e, ui); });
  play.addEventListener('click', toggle); big.addEventListener('click', toggle); v.addEventListener('click', toggle);
  function seekTo(x) { var r = scrub.getBoundingClientRect(), d = dur(); if (d) v.currentTime = Math.max(0, Math.min(1, (x - r.left) / r.width)) * d; }
  var down = false;
  scrub.addEventListener('pointerdown', function (e) { down = true; scrub.setPointerCapture(e.pointerId); seekTo(e.clientX); });
  scrub.addEventListener('pointermove', function (e) { if (down) seekTo(e.clientX); });
  scrub.addEventListener('pointerup', function () { down = false; });
  scrub.addEventListener('keydown', function (e) { if (e.key === 'ArrowRight') v.currentTime += 5; else if (e.key === 'ArrowLeft') v.currentTime -= 5; else return; e.preventDefault(); });
  mute.addEventListener('click', function () { v.muted = !v.muted; });
  vol.addEventListener('input', function () { v.volume = +vol.value; v.muted = v.volume === 0; });
  fs.addEventListener('click', function () {
    var d = document;
    if (d.fullscreenElement || d.webkitFullscreenElement) (d.exitFullscreen || d.webkitExitFullscreen).call(d);
    else if (k.requestFullscreen) k.requestFullscreen(); else if (k.webkitRequestFullscreen) k.webkitRequestFullscreen(); else if (v.webkitEnterFullscreen) v.webkitEnterFullscreen();
  });
  // clickable m:ss timestamps in replies
  document.querySelectorAll('.ts').forEach(function (b) {
    b.addEventListener('click', function () {
      var t = +b.dataset.t;
      if (v.readyState < 1) v.addEventListener('loadedmetadata', function f() { v.removeEventListener('loadedmetadata', f); v.currentTime = t; });
      else v.currentTime = t;
      var p = v.play(); if (p && p.catch) p.catch(function () {});
      k.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  });
  ui();
})();
