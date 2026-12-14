const router = require('express').Router();
const bcrypt = require('bcryptjs'), { z } = require('zod'), multer = require('multer'), rateLimit = require('express-rate-limit');
const pool = require('./db'), cloud = require('./cloud');

// ---------- helpers ----------
// Strip anything tag-like; EJS also escapes on output (defence in depth).
const clean = s => String(s).replace(/<[^>]*>/g, '').replace(/[<>]/g, '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();
const txt = (min, max) => z.string().transform(clean).pipe(z.string().min(min).max(max));
const hex = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
const parse = (schema, data) => {
  const r = schema.safeParse(data || {});
  if (!r.success) throw Object.assign(new Error('Invalid input: check "' + (r.error.issues[0].path.join('.') || 'form') + '" (max 3,000 characters per post).'), { status: 400 });
  return r.data;
};
const pid = req => { const n = parseInt(req.params.id, 10); return Number.isSafeInteger(n) && n > 0 ? n : null; };
const need = (req, res, next) => req.me ? next() : res.redirect('/login');
const csrf = (req, res, next) => {
  const t = (req.body && req.body._csrf) || req.query._csrf;
  if (t !== req.session.csrf) return next(Object.assign(new Error('Invalid form token. Reload the page and try again.'), { status: 403 }));
  next();
};
const limiter = (min, limit, extra = {}) => rateLimit({ windowMs: min * 60000, limit, standardHeaders: true, legacyHeaders: false,
  handler: (req, res) => res.status(429).render('msg', { title: 'Slow down', msg: 'Too many requests. Please try again later.' }), ...extra });
const regLimit = limiter(60, 3), loginLimit = limiter(15, 20), threadLimit = limiter(10, 3),
  replyLimit = limiter(10, 10), uploadLimit = limiter(15, 5, { skip: req => !req.file });
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 3 * 1024 * 1024, files: 1 },
  fileFilter: (req, f, cb) => cb(null, /^image\/(jpeg|png|gif|webp)$/.test(f.mimetype)) });
const up = field => (req, res, next) => upload.single(field)(req, res, e =>
  e ? next(Object.assign(new Error('Image must be JPG/PNG/GIF/WEBP and under 3 MB.'), { status: 400 })) : next());
const back = (req, res, fallback) => res.redirect(fallback);
const flash = (req, m) => { req.session.flash = m; };

const THEMES = {
  classic: { bg: '#EEF3FA', border: '#99B3D9', accent: '#0033CC' },
  olive: { bg: '#EEF1E0', border: '#8A9A5B', accent: '#556B2F' },
  slate: { bg: '#E6E9ED', border: '#8895A5', accent: '#3B4C5E' },
  dark: { bg: '#1B1B1B', border: '#555555', accent: '#66AAFF' },
  holiday: { bg: '#F3EAEA', border: '#2E7D32', accent: '#B71C1C' }
};
const LIST = `SELECT t.id,t.user_id,t.title,t.body,t.image_url,t.image_public_id,t.views,t.created_at,u.username,c.name cat,c.slug,c.icon,
  COALESCE((SELECT AVG(stars) FROM ratings r WHERE r.thread_id=t.id),0)::float rating,
  (SELECT COUNT(*) FROM ratings r WHERE r.thread_id=t.id)::int votes,
  (SELECT COUNT(*) FROM replies p WHERE p.thread_id=t.id)::int replies
  FROM threads t JOIN users u ON u.id=t.user_id JOIN categories c ON c.id=t.category_id`;
const SORT = { recent: 't.created_at DESC', viewed: 't.views DESC', rated: 'rating DESC, votes DESC', discussed: 'replies DESC, t.created_at DESC' };
const cats = async () => (await pool.query('SELECT c.*,(SELECT COUNT(*) FROM threads t WHERE t.category_id=c.id)::int n FROM categories c ORDER BY c.id')).rows;

// ---------- pages ----------
router.get('/', async (req, res) => {
  const [f, d, c, a] = await Promise.all([
    pool.query(LIST + ' ORDER BY rating DESC, t.views DESC LIMIT 4'),
    pool.query(LIST + ' ORDER BY replies DESC, t.created_at DESC LIMIT 5'),
    cats(),
    pool.query(`SELECT u.username,((SELECT COUNT(*) FROM threads t WHERE t.user_id=u.id)+(SELECT COUNT(*) FROM replies r WHERE r.user_id=u.id))::int n
                FROM users u ORDER BY n DESC, u.id LIMIT 5`)]);
  res.render('home', { title: 'Home', featured: f.rows, discussed: d.rows, cats: c, active: a.rows });
});
router.get('/categories', async (req, res) => res.render('categories', { title: 'Categories', cats: await cats() }));
router.get('/browse', async (req, res) => {
  const sort = SORT[req.query.sort] ? req.query.sort : 'recent';
  const q = String(req.query.q || '').slice(0, 100), cat = String(req.query.cat || '').slice(0, 40);
  const w = [], p = [];
  if (q) { p.push('%' + q.replace(/[%_\\]/g, '\\$&') + '%'); w.push(`(t.title ILIKE $${p.length} OR t.body ILIKE $${p.length})`); }
  if (cat) { p.push(cat); w.push(`c.slug=$${p.length}`); }
  const r = await pool.query(LIST + (w.length ? ' WHERE ' + w.join(' AND ') : '') + ' ORDER BY ' + SORT[sort] + ' LIMIT 50', p);
  res.render('browse', { title: 'Browse Threads', threads: r.rows, sort, q, cat, cats: await cats() });
});

// ---------- auth ----------
router.get('/register', (req, res) => res.render('auth', { title: 'Register', mode: 'register' }));
router.get('/login', (req, res) => res.render('auth', { title: 'Login', mode: 'login' }));
router.post('/register', regLimit, csrf, async (req, res) => {
  const d = parse(z.object({ username: z.string().regex(/^[A-Za-z0-9_]{3,20}$/), password: z.string().min(8).max(72) }), req.body);
  try {
    const r = await pool.query('INSERT INTO users (username,password_hash) VALUES ($1,$2) RETURNING id', [d.username, await bcrypt.hash(d.password, 12)]);
    await new Promise((ok, no) => req.session.regenerate(e => e ? no(e) : ok()));
    req.session.uid = r.rows[0].id;
    res.redirect('/settings');
  } catch (e) {
    if (e.code === '23505') throw Object.assign(new Error('That username is taken.'), { status: 400 });
    throw e;
  }
});
router.post('/login', loginLimit, csrf, async (req, res) => {
  const d = parse(z.object({ username: z.string().max(20), password: z.string().max(72) }), req.body);
  const r = await pool.query('SELECT id,password_hash FROM users WHERE lower(username)=lower($1)', [d.username]);
  const ok = r.rows[0] && await bcrypt.compare(d.password, r.rows[0].password_hash);
  if (!ok) throw Object.assign(new Error('Wrong username or password.'), { status: 401 });
  await new Promise((ok2, no) => req.session.regenerate(e => e ? no(e) : ok2()));
  req.session.uid = r.rows[0].id;
  res.redirect('/');
});
router.post('/logout', csrf, (req, res) => req.session.destroy(() => res.clearCookie('threadly.sid').redirect('/')));

// ---------- threads ----------
router.get('/post', need, async (req, res) => res.render('post', { title: 'Post a Thread', cats: await cats() }));
router.post('/thread/new', need, up('image'), csrf, threadLimit, uploadLimit, async (req, res) => {
  const d = parse(z.object({ title: txt(3, 120), body: txt(1, 3000), category_id: z.coerce.number().int().positive(),
    image_url: z.string().max(500).optional().default('') }), req.body);
  let img = null, pubId = null;
  if (req.file) {
    if (!cloud.enabled()) throw Object.assign(new Error('Image uploads are not configured on this server.'), { status: 503 });
    const r = await cloud.upload(req.file.buffer, { folder: 'threadly/threads', transformation: [{ width: 800, crop: 'limit', quality: 'auto', fetch_format: 'auto' }] });
    img = r.url; pubId = r.id;
  } else if (d.image_url.trim()) {
    let u; try { u = new URL(d.image_url.trim()); } catch { u = null; }
    if (!u || u.protocol !== 'https:') throw Object.assign(new Error('Image URL must start with https://'), { status: 400 });
    img = u.href;
  }
  try {
    const r = await pool.query('INSERT INTO threads (user_id,category_id,title,body,image_url,image_public_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
      [req.me.id, d.category_id, d.title, d.body, img, pubId]);
    res.redirect('/thread/' + r.rows[0].id);
  } catch (e) {
    await cloud.destroy(pubId);
    if (e.code === '23503') throw Object.assign(new Error('Unknown category.'), { status: 400 });
    throw e;
  }
});
router.get('/thread/:id', async (req, res, next) => {
  const id = pid(req); if (!id) return next();
  const u = await pool.query('UPDATE threads SET views=views+1 WHERE id=$1 RETURNING id', [id]);
  if (!u.rowCount) return next();
  const t = (await pool.query(LIST + ' WHERE t.id=$1', [id])).rows[0];
  const [rep, au, mine] = await Promise.all([
    pool.query('SELECT r.id,r.user_id,r.body,r.created_at,u.username FROM replies r JOIN users u ON u.id=r.user_id WHERE r.thread_id=$1 ORDER BY r.created_at,r.id', [id]),
    pool.query('SELECT username,avatar_url,headline,created_at FROM users WHERE id=$1', [t.user_id]),
    req.me ? pool.query('SELECT stars FROM ratings WHERE thread_id=$1 AND user_id=$2', [id, req.me.id]) : { rows: [] }]);
  res.render('thread', { title: t.title, t, replies: rep.rows, author: au.rows[0], myStars: mine.rows[0]?.stars || 0,
    permalink: (process.env.FRONTEND_URL || (req.protocol + '://' + req.get('host'))).replace(/\/$/, '') + '/thread/' + id });
});
router.post('/thread/:id/rate', need, csrf, async (req, res, next) => {
  const id = pid(req); if (!id) return next();
  const d = parse(z.object({ stars: z.coerce.number().int().min(1).max(5) }), req.body);
  try { await pool.query('INSERT INTO ratings (thread_id,user_id,stars) VALUES ($1,$2,$3) ON CONFLICT (thread_id,user_id) DO UPDATE SET stars=$3', [id, req.me.id, d.stars]); }
  catch (e) { if (e.code !== '23503') throw e; return next(); }
  res.redirect('/thread/' + id);
});
router.post('/thread/:id/reply', need, csrf, replyLimit, async (req, res, next) => {
  const id = pid(req); if (!id) return next();
  const d = parse(z.object({ body: txt(1, 3000) }), req.body);
  try { await pool.query('INSERT INTO replies (thread_id,user_id,body) VALUES ($1,$2,$3)', [id, req.me.id, d.body]); }
  catch (e) { if (e.code !== '23503') throw e; return next(); }
  res.redirect('/thread/' + id + '#replies');
});
// Ownership is verified in SQL: the WHERE clause includes user_id.
router.post('/thread/:id/delete', need, csrf, async (req, res, next) => {
  const id = pid(req); if (!id) return next();
  const r = await pool.query('DELETE FROM threads WHERE id=$1 AND user_id=$2 RETURNING image_public_id', [id, req.me.id]);
  if (!r.rowCount) throw Object.assign(new Error('You can only delete your own threads.'), { status: 403 });
  await cloud.destroy(r.rows[0].image_public_id);
  res.redirect('/user/' + req.me.username);
});
router.post('/reply/:id/delete', need, csrf, async (req, res, next) => {
  const id = pid(req); if (!id) return next();
  const r = await pool.query('DELETE FROM replies WHERE id=$1 AND user_id=$2 RETURNING thread_id', [id, req.me.id]);
  if (!r.rowCount) throw Object.assign(new Error('You can only delete your own replies.'), { status: 403 });
  res.redirect('/thread/' + r.rows[0].thread_id);
});

// ---------- channels ----------
router.get('/user/:username', async (req, res, next) => {
  const ur = await pool.query('SELECT * FROM users WHERE lower(username)=lower($1)', [String(req.params.username).slice(0, 20)]);
  const u = ur.rows[0]; if (!u) return next();
  const tab = req.query.tab === 'replies' ? 'replies' : 'threads';
  const [th, rp, cm, st, ft] = await Promise.all([
    pool.query(LIST + ' WHERE t.user_id=$1 ORDER BY t.created_at DESC LIMIT 30', [u.id]),
    pool.query(`SELECT r.body,r.created_at,t.id thread_id,t.title FROM replies r JOIN threads t ON t.id=r.thread_id WHERE r.user_id=$1 ORDER BY r.created_at DESC LIMIT 30`, [u.id]),
    pool.query(`SELECT c.id,c.author_id,c.body,c.created_at,a.username,a.avatar_url FROM channel_comments c JOIN users a ON a.id=c.author_id WHERE c.channel_user_id=$1 ORDER BY c.created_at DESC LIMIT 30`, [u.id]),
    pool.query(`SELECT COALESCE((SELECT SUM(views) FROM threads WHERE user_id=$1),0)::int views,
      ((SELECT COUNT(*) FROM threads WHERE user_id=$1)+(SELECT COUNT(*) FROM replies WHERE user_id=$1))::int posts`, [u.id]),
    u.featured_thread_id ? pool.query(LIST + ' WHERE t.id=$1 AND t.user_id=$2', [u.featured_thread_id, u.id]) : { rows: [] }]);
  res.render('user', { title: u.username + "'s Channel", chan: u, tab, threads: th.rows, replies: rp.rows, comments: cm.rows, stats: st.rows[0], featured: ft.rows[0] });
});
router.post('/user/:username/comment', need, csrf, replyLimit, async (req, res, next) => {
  const d = parse(z.object({ body: txt(1, 500) }), req.body);
  const u = (await pool.query('SELECT id,username,guestbook_enabled FROM users WHERE lower(username)=lower($1)', [req.params.username])).rows[0];
  if (!u) return next();
  if (!u.guestbook_enabled) throw Object.assign(new Error('This channel has comments turned off.'), { status: 403 });
  await pool.query('INSERT INTO channel_comments (channel_user_id,author_id,body) VALUES ($1,$2,$3)', [u.id, req.me.id, d.body]);
  res.redirect('/user/' + u.username + '#comments');
});
router.post('/comment/:id/delete', need, csrf, async (req, res, next) => {
  const id = pid(req); if (!id) return next();
  // allowed for the comment author or the channel owner
  const r = await pool.query('DELETE FROM channel_comments WHERE id=$1 AND (author_id=$2 OR channel_user_id=$2) RETURNING channel_user_id', [id, req.me.id]);
  if (!r.rowCount) throw Object.assign(new Error('Not allowed.'), { status: 403 });
  const cu = (await pool.query('SELECT username FROM users WHERE id=$1', [r.rows[0].channel_user_id])).rows[0];
  res.redirect('/user/' + cu.username + '#comments');
});

router.get('/settings', need, async (req, res) => {
  const u = (await pool.query('SELECT * FROM users WHERE id=$1', [req.me.id])).rows[0];
  const mine = (await pool.query('SELECT id,title FROM threads WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50', [req.me.id])).rows;
  res.render('settings', { title: 'Channel Settings', u, mine, themes: THEMES });
});
router.post('/settings', need, up('avatar'), csrf, uploadLimit, async (req, res) => {
  const d = parse(z.object({ headline: txt(0, 100), bio: txt(0, 1000), theme: z.enum(['classic', 'olive', 'slate', 'dark', 'holiday', 'custom']),
    bg_color: hex, border_color: hex, accent_color: hex, featured_thread_id: z.string().optional() }), req.body);
  let { bg_color, border_color, accent_color } = d;
  if (THEMES[d.theme]) ({ bg: bg_color, border: border_color, accent: accent_color } = THEMES[d.theme]);
  let featured = null;
  const fid = parseInt(d.featured_thread_id, 10);
  if (Number.isSafeInteger(fid) && (await pool.query('SELECT 1 FROM threads WHERE id=$1 AND user_id=$2', [fid, req.me.id])).rowCount) featured = fid;
  const guest = req.body.guestbook === 'on';
  await pool.query(`UPDATE users SET headline=$1,bio=$2,theme=$3,bg_color=$4,border_color=$5,accent_color=$6,featured_thread_id=$7,guestbook_enabled=$8 WHERE id=$9`,
    [d.headline, d.bio, d.theme, bg_color, border_color, accent_color, featured, guest, req.me.id]);
  if (req.file) {
    if (!cloud.enabled()) throw Object.assign(new Error('Image uploads are not configured on this server.'), { status: 503 });
    const old = (await pool.query('SELECT avatar_public_id FROM users WHERE id=$1', [req.me.id])).rows[0].avatar_public_id;
    const r = await cloud.upload(req.file.buffer, { folder: 'threadly/avatars',
      transformation: [{ width: 96, height: 96, crop: 'fill', gravity: 'face', fetch_format: 'auto' }] });
    await pool.query('UPDATE users SET avatar_url=$1,avatar_public_id=$2 WHERE id=$3', [r.url, r.id, req.me.id]);
    await cloud.destroy(old);
  }
  flash(req, 'Settings saved.');
  res.redirect('/user/' + req.me.username);
});

module.exports = router;
