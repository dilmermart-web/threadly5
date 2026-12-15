// Template helpers (exposed as app.locals in server.js)
const ADMIN = 'threadlyoffical'; // site admin username, compared case-insensitively
const num = h => parseInt(String(/^#[0-9A-Fa-f]{6}$/.test(h) ? h : '#FFFFFF').slice(1), 16);
module.exports = {
  // Dates always shown in Eastern time (Render runs in UTC)
  fmt: d => new Date(d).toLocaleDateString('en-US', { timeZone: 'America/Toronto', month: 'short', day: 'numeric', year: 'numeric' }),
  stars: n => { const r = Math.round(n || 0); return '★'.repeat(r) + '☆'.repeat(5 - r); },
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
