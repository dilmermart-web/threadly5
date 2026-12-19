// Template helpers (exposed as app.locals in server.js)
const ADMIN = 'threadlyoffical'; // site admin username, compared case-insensitively
const MOD = 'catc1'; // moderator username (green [MOD] badge, priority reports)
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const num = h => parseInt(String(/^#[0-9A-Fa-f]{6}$/.test(h) ? h : '#FFFFFF').slice(1), 16);
module.exports = {
  // Dates always shown in Eastern time (Render runs in UTC)
  fmt: d => new Date(d).toLocaleDateString('en-US', { timeZone: 'America/Toronto', month: 'short', day: 'numeric', year: 'numeric' }),
  stars: n => { const r = Math.round(n || 0); return '★'.repeat(r) + '☆'.repeat(5 - r); },
  // optimize at delivery: adds f_auto,q_auto to Cloudinary URLs (stored URL stays the plain secure_url)
  img: u => !u ? '' : (/^https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/v?\d/.test(u) ? u.replace('/image/upload/', '/image/upload/f_auto,q_auto/') : u),
  MOD,
  mss: s => { s = Math.max(0, Math.floor(+s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); },
  // Turns m:ss in reply text into seek buttons on video threads. All text is HTML-escaped first, so it is XSS-safe.
  linkTimes: (text, dur) => {
    const t = String(text), max = Math.min(90, +dur || 90); let out = '', last = 0;
    for (const m of t.matchAll(/(?<![\d:])(\d{1,2}):([0-5]\d)(?![\d:])/g)) {
      const sec = +m[1] * 60 + +m[2];
      out += esc(t.slice(last, m.index));
      out += sec <= max ? `<button type="button" class="ts" data-t="${sec}">${m[1]}:${m[2]}</button>` : esc(m[0]);
      last = m.index + m[0].length;
    }
    return out + esc(t.slice(last));
  },
  isModName: n => String(n || '').toLowerCase() === MOD,
  isAdminName: n => String(n || '').toLowerCase() === ADMIN,
  rgba: (h, a) => { const n = num(h); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`; },
  // readable text colour for a given box background
  txtOn: h => { const n = num(h); return 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 140 ? '#222222' : '#EEEEEE'; },
  // https-only, and every char that could break out of a CSS url(...) is percent-encoded
  cssUrl: u => {
    try {
      const h = new URL(String(u || ''));
      if (h.protocol !== 'https:') return '';
      return h.href.replace(/[^A-Za-z0-9\-._~:\/?#\[\]@!$&*+,=%]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
    } catch { return ''; }
  }
};
