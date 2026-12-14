// December only (getMonth() === 11): lightweight pixel snow, never blocks clicks.
(function () {
  if (new Date().getMonth() !== 11) return;
  var c = document.createElement('canvas'); c.id = 'snow'; document.body.appendChild(c);
  var x = c.getContext('2d'), W, H, on = true, flakes = [];
  try { on = localStorage.getItem('snow') !== 'off'; } catch (e) {}
  function size() { W = c.width = innerWidth; H = c.height = innerHeight; }
  size(); addEventListener('resize', size);
  for (var i = 0; i < 70; i++) flakes.push({ x: Math.random() * W, y: Math.random() * H, s: 2 + Math.random() * 2, v: .5 + Math.random(), d: Math.random() * 6 });
  function tick() {
    x.clearRect(0, 0, W, H);
    if (on) { x.fillStyle = 'rgba(255,255,255,.95)'; x.strokeStyle = 'rgba(120,150,190,.5)';
      flakes.forEach(function (f) { f.y += f.v; f.d += .02; f.x += Math.sin(f.d) * .4;
        if (f.y > H) { f.y = -4; f.x = Math.random() * W; }
        var px = f.x | 0, py = f.y | 0, s = f.s | 0; x.fillRect(px, py, s, s); x.strokeRect(px + .5, py + .5, s, s); }); }
    requestAnimationFrame(tick);
  }
  tick();
  var s = document.getElementById('snowtoggle');
  if (s) { var a = document.createElement('a'); a.href = '#'; a.textContent = 'Toggle Snow'; s.append(' · ', a);
    a.addEventListener('click', function (e) { e.preventDefault(); on = !on; try { localStorage.setItem('snow', on ? 'on' : 'off'); } catch (er) {} }); }
})();
