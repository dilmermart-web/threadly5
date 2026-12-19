require('dotenv').config();
const path = require('path'), crypto = require('crypto');
const express = require('express'), helmet = require('helmet'), cors = require('cors');
const session = require('express-session'), PgStore = require('connect-pg-simple')(session);
const pool = require('./db');
if (!process.env.SESSION_SECRET) throw new Error('SESSION_SECRET is required');
const app = express();
const prod = process.env.NODE_ENV === 'production';
// Render sends traffic through Cloudflare and internal 10.x proxies. Trusting only those hops
// makes req.ip the real visitor (spoofed X-Forwarded-For entries are ignored), so rate limits are per person.
app.set('trust proxy', ['loopback', 'linklocal', 'uniquelocal',
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20',
  '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
  '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32']);
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
const H = require('./helpers');
Object.assign(app.locals, H);
app.use(helmet({ contentSecurityPolicy: { directives: {
  defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"],
  mediaSrc: ["'self'", 'https:', 'blob:'], // blob: lets the upload form read a chosen clip's length before sending it
  imgSrc: ["'self'", 'data:', 'https:'], objectSrc: ["'none'"], frameAncestors: ["'none'"], formAction: ["'self'"] } } }));
app.use(cors({ origin: process.env.FRONTEND_URL || false, credentials: true }));
app.use(express.urlencoded({ extended: false, limit: '20kb' }));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: 0 } /* always revalidate (ETag) so updates show up right after a deploy */));
app.use(session({
  store: new PgStore({ pool, tableName: 'session' }),
  secret: process.env.SESSION_SECRET, name: 'threadly.sid', resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, secure: prod, sameSite: 'strict', maxAge: 7 * 864e5 }
}));
app.use(async (req, res, next) => {
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
  res.locals.csrf = req.session.csrf; res.locals.q = ''; res.locals.me = null; req.me = null; req.isAdmin = res.locals.isAdmin = false; req.isMod = res.locals.isMod = false; res.locals.reportCount = 0;
  res.locals.flash = req.session.flash || null; delete req.session.flash;
  if (req.session.uid) {
    const r = await pool.query('SELECT id,username,avatar_url FROM users WHERE id=$1', [req.session.uid]);
    req.me = res.locals.me = r.rows[0] || null;
    if (req.me) {
      req.isAdmin = res.locals.isAdmin = H.isAdminName(req.me.username);
      req.isMod = res.locals.isMod = H.isModName(req.me.username);
      if (req.isAdmin) res.locals.reportCount = +(await pool.query('SELECT COUNT(*) FROM reports')).rows[0].count;
    }
  }
  next();
});
app.use(require('./routes'));
app.use((req, res) => res.status(404).render('msg', { title: 'Not found', msg: 'Page not found.' }));
app.use((err, req, res, next) => {
  const known = err.status && err.status < 500;
  if (!known) console.error(err);
  res.status(err.status || 500).render('msg', { title: 'Error', msg: known ? err.message : 'Something went wrong.' });
});
app.listen(process.env.PORT || 3000, () => console.log('Threadly listening'));
