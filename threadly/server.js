require('dotenv').config();
const path = require('path'), crypto = require('crypto');
const express = require('express'), helmet = require('helmet'), cors = require('cors');
const session = require('express-session'), PgStore = require('connect-pg-simple')(session);
const pool = require('./db');
if (!process.env.SESSION_SECRET) throw new Error('SESSION_SECRET is required');
const app = express();
const prod = process.env.NODE_ENV === 'production';
app.set('trust proxy', 1);
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.locals.fmt = d => new Date(d).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
app.locals.stars = n => { const r = Math.round(n || 0); return '★'.repeat(r) + '☆'.repeat(5 - r); };
app.use(helmet({ contentSecurityPolicy: { directives: {
  defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"],
  imgSrc: ["'self'", 'data:', 'https:'], objectSrc: ["'none'"], frameAncestors: ["'none'"], formAction: ["'self'"] } } }));
app.use(cors({ origin: process.env.FRONTEND_URL || false, credentials: true }));
app.use(express.urlencoded({ extended: false, limit: '20kb' }));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));
app.use(session({
  store: new PgStore({ pool, tableName: 'session' }),
  secret: process.env.SESSION_SECRET, name: 'threadly.sid', resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, secure: prod, sameSite: 'strict', maxAge: 7 * 864e5 }
}));
app.use(async (req, res, next) => {
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
  res.locals.csrf = req.session.csrf; res.locals.q = ''; res.locals.me = null; req.me = null;
  res.locals.flash = req.session.flash || null; delete req.session.flash;
  if (req.session.uid) {
    const r = await pool.query('SELECT id,username,avatar_url FROM users WHERE id=$1', [req.session.uid]);
    req.me = res.locals.me = r.rows[0] || null;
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
