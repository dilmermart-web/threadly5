const router = require('express').Router();
const bcrypt = require('bcryptjs'), { z } = require('zod'), multer = require('multer'), rateLimit = require('express-rate-limit');
const crypto = require('crypto');
const pool = require('./db'), cloud = require('./cloud'), r2 = require('./r2'), thumb = require('./thumb');
const { MOD } = require('./helpers');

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
  handler: (req, res) => { console.warn('rate limited', req.ip, req.method, req.path, 'xff=' + req.headers['x-forwarded-for']); res.status(429).render('msg', { title: 'Slow down', msg: 'Too many requests. Please try again later.' }); }, ...extra });
// register: failed attempts (typos, taken username) don't use up the quota; login: only failed logins count
const regLimit = limiter(60, 10, { skipFailedRequests: true }), loginLimit = limiter(15, 20, { skipSuccessfulRequests: true }), threadLimit = limiter(10, 3, { skipFailedRequests: true }),
  replyLimit = limiter(10, 10, { skipFailedRequests: true }), friendLimit = limiter(10, 20, { skipFailedRequests: true });
// videos go to R2 (own 2-per-30-min limit), so only image files count toward the Cloudinary upload limit
const filesOf = req => (req.files ? Object.values(req.files).flat() : (req.file ? [req.file] : [])).filter(f => f.fieldname !== 'video');
const uploadLimit = limiter(15, 5, { skip: req => !filesOf(req).length });
// counts every uploaded file against the 5 per 15 minutes limit
const uploadN = (req, res, next) => {
  const n = filesOf(req).length; let i = 0;
  if (!n) return next();
  const step = err => (err || ++i >= n) ? next(err) : uploadLimit(req, res, step);
  uploadLimit(req, res, step);
};
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 3 * 1024 * 1024, files: 3 },
  fileFilter: (req, f, cb) => cb(/^image\/(jpe?g|pjpeg|png|gif|webp)$/.test(f.mimetype) ? null : Object.assign(new Error('bad type'), { code: 'BAD_TYPE' }), true) });
const upErr = e => Object.assign(new Error(e.code === 'LIMIT_FILE_SIZE' ? 'Each image must be under 3 MB.' : e.code === 'BAD_TYPE' ? "That file type isn't supported. Use JPG, PNG, GIF or WEBP (iPhone HEIC photos won't work; screenshot it or export as JPG)." : 'Could not read the upload. Use JPG, PNG, GIF or WEBP images under 3 MB each.'), { status: 400 });
const up = field => (req, res, next) => upload.single(field)(req, res, e =>
  e ? next(upErr(e)) : next());
const upFields = (req, res, next) => upload.fields([{ name: 'avatar', maxCount: 1 }, { name: 'bg_image', maxCount: 1 }, { name: 'box_image', maxCount: 1 }])(req, res, e =>
  e ? next(upErr(e)) : next());
const flash = (req, m) => { req.session.flash = m; };

// ---------- video upload plumbing ----------
const bad = m => Object.assign(new Error(m), { status: 400 });
const uploadPost = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024, files: 3 },
  fileFilter: (req, f, cb) => {
    const ok = f.fieldname === 'video' ? /^video\/(mp4|webm)$/.test(f.mimetype)
      : f.fieldname === 'poster' ? /^image\/(jpe?g|pjpeg|png|webp)$/.test(f.mimetype)
      : /^image\/(jpe?g|pjpeg|png|gif|webp)$/.test(f.mimetype);
    cb(ok ? null : Object.assign(new Error('bad type'), { code: 'BAD_TYPE' }), true);
  } });
const upPost = (req, res, next) => uploadPost.fields([{ name: 'image', maxCount: 1 }, { name: 'video', maxCount: 1 }, { name: 'poster', maxCount: 1 }])(req, res, e =>
  e ? next(bad(e.code === 'LIMIT_FILE_SIZE' ? 'File too large: videos max 12 MB, photos 3 MB, posters 1 MB.'
    : e.code === 'BAD_TYPE' ? 'Unsupported file. Photos: JPG/PNG/GIF/WEBP. Posters: JPG/PNG/WEBP. Videos: MP4 or WEBM.' : 'Could not read the upload.')) : next());
const checkSizes = (req, res, next) => {
  const F = req.files || {};
  if ((F.image || []).some(f => f.size > 3 * 1024 * 1024)) return next(bad('Photos must be under 3 MB.'));
  if ((F.poster || []).some(f => f.size > 1024 * 1024)) return next(bad('The poster thumbnail must be under 1 MB.'));
  next();
};
// check the real bytes: MP4 has "ftyp" at byte 4, WEBM starts with the EBML header
const sniffVideo = b => {
  if (!b || b.length < 12) return null;
  if (b.subarray(4, 8).toString('latin1') === 'ftyp') return 'mp4';
  if (b[0] === 0x1A && b[1] === 0x45 && b[2] === 0xDF && b[3] === 0xA3) return 'webm';
  return null;
};
const videoLimit = limiter(30, 2, { skipFailedRequests: true, skip: req => !(req.files && req.files.video) }); // max 2 videos / 30 min / IP
const reportLimit = limiter(10, 5, { skipFailedRequests: true });

const THEMES = {
  classic: { bg: '#EEF3FA', border: '#99B3D9', accent: '#0033CC', box: '#FFFFFF' },
  olive: { bg: '#EEF1E0', border: '#8A9A5B', accent: '#556B2F', box: '#FFFFFF' },
  slate: { bg: '#E6E9ED', border: '#8895A5', accent: '#3B4C5E', box: '#FFFFFF' },
  dark: { bg: '#1B1B1B', border: '#555555', accent: '#66AAFF', box: '#262626' },
  holiday: { bg: '#F3EAEA', border: '#2E7D32', accent: '#B71C1C', box: '#FFFFFF' }
};
const LIST = `SELECT t.id,t.user_id,t.title,t.body,t.image_url,t.image_public_id,t.media_type,t.video_url,t.video_key,t.duration_sec,t.views,t.created_at,u.username,c.name cat,c.slug,c.icon,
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
    pool.query(LIST + " ORDER BY (SELECT COUNT(*) FROM replies p WHERE p.thread_id=t.id AND p.created_at >= now() - interval '24 hours') DESC, t.created_at DESC LIMIT 5"),
    cats(),
    pool.query(`SELECT u.username,((SELECT COUNT(*) FROM threads t WHERE t.user_id=u.id)+(SELECT COUNT(*) FROM replies r WHERE r.user_id=u.id))::int n
                FROM users u WHERE lower(u.username) <> 'threadly_team' ORDER BY n DESC, u.id LIMIT 5`)]);
  res.render('home', { title: 'Home', featured: f.rows, discussed: d.rows, cats: c, active: a.rows });
});
router.get('/categories', async (req, res) => res.render('categories', { title: 'Categories', cats: await cats() }));
router.get('/browse', async (req, res) => {
  const sort = SORT[req.query.sort] ? req.query.sort : 'recent';
  const q = String(req.query.q || '').slice(0, 100), cat = String(req.query.cat || '').slice(0, 40);
  const w = [], p = [];
  if (q) { p.push('%' + q.replace(/[%_\\]/g, '\\$&') + '%'); w.push(`(t.title ILIKE $${p.length} OR t.body ILIKE $${p.length})`); }
  if (cat) { p.push(cat); w.push(`c.slug=$${p.length}`); }
  const type = req.query.type === 'video' ? 'video' : '';
  if (type) w.push("t.media_type='video'");
  const r = await pool.query(LIST + (w.length ? ' WHERE ' + w.join(' AND ') : '') + ' ORDER BY ' + SORT[sort] + ' LIMIT 50', p);
  res.render('browse', { title: 'Browse Threads', threads: r.rows, sort, q, cat, type, cats: await cats() });
});

// ---------- auth ----------
router.get('/register', (req, res) => res.render('auth', { title: 'Register', mode: 'register' }));
router.get('/login', (req, res) => res.render('auth', { title: 'Login', mode: 'login' }));
router.post('/register', regLimit, csrf, async (req, res) => {
  const d = parse(z.object({ username: z.string().regex(/^[A-Za-z0-9_]{3,20}$/), password: z.string().min(8).max(72) }), req.body);
  if (d.username.toLowerCase() === 'threadly_team') throw Object.assign(new Error('That username is reserved.'), { status: 400 });
  try {
    const r = await pool.query('INSERT INTO users (username,password_hash) VALUES ($1,$2) RETURNING id', [d.username, await bcrypt.hash(d.password, 10)]);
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
router.get('/post', need, async (req, res) => res.render('post', { title: 'Post a Thread', cats: await cats(), videoOn: r2.enabled() }));
router.post('/thread/new', need, upPost, csrf, checkSizes, threadLimit, videoLimit, uploadN, async (req, res) => {
  const d = parse(z.object({ title: txt(3, 120), body: txt(1, 3000), category_id: z.coerce.number().int().positive(),
    image_url: z.string().max(500).optional().default('') }), req.body);
  const F = req.files || {}, vid = (F.video || [])[0], poster = (F.poster || [])[0], image = (F.image || [])[0];
  const dur = parseInt(req.body.duration_sec, 10);
  let img = null, pubId = null, vUrl = null, vKey = null, media = 'image', secs = null, id;
  try {
    if (vid) {
      const kind = sniffVideo(vid.buffer);
      if (image || d.image_url.trim()) throw bad('Choose a photo or a video, not both.');
      if (!kind) throw bad("That file isn't a real MP4 or WEBM video.");
      if (!Number.isInteger(dur) || dur < 1 || dur > 90) throw bad('Videos must be between 1 second and 1:30 long.');
      if (!r2.enabled()) throw Object.assign(new Error('Video uploads are not configured on this server.'), { status: 503 });
      if (poster) {
        if (!cloud.enabled()) throw Object.assign(new Error('Image uploads are not configured on this server.'), { status: 503 });
        const r = await cloud.upload(poster.buffer, { folder: 'threadly/thumbs', transformation: [{ width: 480, crop: 'limit' }] });
        img = r.url; pubId = r.id;
      } else if (cloud.enabled()) {
        // no poster picked (and none made by the browser): grab a frame on the server. Best effort - never blocks the post.
        try {
          const frame = await thumb.frame(vid.buffer, kind, dur);
          if (frame) { const r = await cloud.upload(frame, { folder: 'threadly/thumbs', transformation: [{ width: 480, crop: 'limit' }] }); img = r.url; pubId = r.id; }
        } catch { img = null; pubId = null; }
      }
      vKey = 'videos/' + crypto.randomUUID() + '.' + kind;
      vUrl = await r2.upload(vid.buffer, vKey, kind === 'webm' ? 'video/webm' : 'video/mp4');
      media = 'video'; secs = dur;
    } else if (poster) {
      throw bad('A poster thumbnail needs a video.');
    } else if (image) {
      if (!cloud.enabled()) throw Object.assign(new Error('Image uploads are not configured on this server.'), { status: 503 });
      const r = await cloud.upload(image.buffer, { folder: 'threadly/threads', transformation: [{ width: 800, crop: 'limit' }] });
      img = r.url; pubId = r.id;
    } else if (d.image_url.trim()) {
      let u; try { u = new URL(d.image_url.trim()); } catch { u = null; }
      if (!u || u.protocol !== 'https:') throw bad('Image URL must start with https://');
      img = u.href;
    }
    const r = await pool.query(`INSERT INTO threads (user_id,category_id,title,body,image_url,image_public_id,media_type,video_url,video_key,duration_sec)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, [req.me.id, d.category_id, d.title, d.body, img, pubId, media, vUrl, vKey, secs]);
    id = r.rows[0].id;
  } catch (e) {
    await Promise.all([cloud.destroy(pubId), r2.destroy(vKey)]); // don't leave orphaned files behind
    if (e.code === '23503') throw bad('Unknown category.');
    throw e;
  }
  res.redirect('/thread/' + id);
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
  const r = await pool.query('DELETE FROM threads WHERE id=$1 AND (user_id=$2 OR $3::boolean) RETURNING image_public_id,video_key', [id, req.me.id, req.isAdmin]);
  if (!r.rowCount) throw Object.assign(new Error('You can only delete your own threads.'), { status: 403 });
  await Promise.all([cloud.destroy(r.rows[0].image_public_id), r2.destroy(r.rows[0].video_key)]);
  res.redirect(req.isAdmin ? '/' : '/user/' + req.me.username);
});
router.post('/reply/:id/delete', need, csrf, async (req, res, next) => {
  const id = pid(req); if (!id) return next();
  const r = await pool.query('DELETE FROM replies WHERE id=$1 AND (user_id=$2 OR $3::boolean) RETURNING thread_id', [id, req.me.id, req.isAdmin]);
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
  let rel = null, pending = [];
  if (req.me && req.me.id !== u.id) {
    const f = (await pool.query('SELECT user_id,status FROM friends WHERE (user_id=$1 AND friend_id=$2) OR (user_id=$2 AND friend_id=$1)', [req.me.id, u.id])).rows[0];
    rel = !f ? 'none' : f.status === 'accepted' ? 'friends' : (f.user_id === req.me.id ? 'sent' : 'incoming');
  }
  if (req.me && req.me.id === u.id) pending = (await pool.query(`SELECT x.username,x.avatar_url FROM friends f JOIN users x ON x.id=f.user_id WHERE f.friend_id=$1 AND f.status='pending' ORDER BY f.created_at`, [u.id])).rows;
  const fr = await pool.query(`SELECT x.username,x.avatar_url FROM friends f JOIN users x ON x.id=CASE WHEN f.user_id=$1 THEN f.friend_id ELSE f.user_id END
    WHERE (f.user_id=$1 OR f.friend_id=$1) AND f.status='accepted' ORDER BY f.created_at DESC`, [u.id]);
  res.render('user', { title: u.username + "'s Channel", chan: u, tab, threads: th.rows, replies: rp.rows, comments: cm.rows, stats: st.rows[0], featured: ft.rows[0],
    rel, pending, friends: fr.rows.slice(0, 12), friendCount: fr.rowCount });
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
  const r = await pool.query('DELETE FROM channel_comments WHERE id=$1 AND (author_id=$2 OR channel_user_id=$2 OR $3::boolean) RETURNING channel_user_id', [id, req.me.id, req.isAdmin]);
  if (!r.rowCount) throw Object.assign(new Error('Not allowed.'), { status: 403 });
  const cu = (await pool.query('SELECT username FROM users WHERE id=$1', [r.rows[0].channel_user_id])).rows[0];
  res.redirect('/user/' + cu.username + '#comments');
});

router.get('/settings', need, async (req, res) => {
  const u = (await pool.query('SELECT * FROM users WHERE id=$1', [req.me.id])).rows[0];
  const mine = (await pool.query('SELECT id,title FROM threads WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50', [req.me.id])).rows;
  res.render('settings', { title: 'Channel Settings', u, mine, themes: THEMES });
});
// ---------- friends ----------
router.post('/user/:username/friend/:action', need, csrf, friendLimit, async (req, res, next) => {
  const a = req.params.action;
  if (!['add', 'accept', 'decline', 'remove'].includes(a)) return next();
  const t = (await pool.query('SELECT id,username FROM users WHERE lower(username)=lower($1)', [String(req.params.username).slice(0, 20)])).rows[0];
  if (!t) return next();
  if (t.id === req.me.id) throw Object.assign(new Error("You can't friend yourself."), { status: 400 });
  const accept = () => pool.query("UPDATE friends SET status='accepted' WHERE user_id=$1 AND friend_id=$2 AND status='pending'", [t.id, req.me.id]);
  if (a === 'add') { if (!(await accept()).rowCount) await pool.query('INSERT INTO friends (user_id,friend_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.me.id, t.id]); }
  else if (a === 'accept') await accept();
  else if (a === 'decline') await pool.query("DELETE FROM friends WHERE user_id=$1 AND friend_id=$2 AND status='pending'", [t.id, req.me.id]);
  else await pool.query('DELETE FROM friends WHERE (user_id=$1 AND friend_id=$2) OR (user_id=$2 AND friend_id=$1)', [req.me.id, t.id]);
  res.redirect(req.body.ret === 'me' ? '/user/' + req.me.username + '#friends' : '/user/' + t.username);
});

// ---------- settings ----------
// avatar: upload only. bg_image / box_image: upload OR pasted https URL, plus a "remove" checkbox.
const IMGS = [
  { col: 'avatar', file: 'avatar', folder: 'threadly/avatars', t: [{ width: 96, height: 96, crop: 'fill', gravity: 'face' }] },
  { col: 'bg_image', file: 'bg_image', paste: true, folder: 'threadly/backgrounds', t: [{ width: 1600, crop: 'limit' }] },
  { col: 'box_image', file: 'box_image', paste: true, folder: 'threadly/boxes', t: [{ width: 1600, crop: 'limit' }] }
];
const httpsUrl = s => {
  let u; try { u = new URL(s); } catch { u = null; }
  if (!u || u.protocol !== 'https:' || s.length > 500) throw Object.assign(new Error('Image URL must start with https://'), { status: 400 });
  return u.href;
};
router.get('/settings', need, async (req, res) => {
  const u = (await pool.query('SELECT * FROM users WHERE id=$1', [req.me.id])).rows[0];
  const mine = (await pool.query('SELECT id,title FROM threads WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50', [req.me.id])).rows;
  res.render('settings', { title: 'Channel Settings', u, mine, themes: THEMES });
});
router.post('/settings', need, upFields, csrf, uploadN, async (req, res) => {
  const d = parse(z.object({ headline: txt(0, 100), bio: txt(0, 1000), theme: z.enum(['classic', 'olive', 'slate', 'dark', 'holiday', 'custom']),
    bg_color: hex, border_color: hex, accent_color: hex, box_bg_color: hex, featured_thread_id: z.string().optional() }), req.body);
  const u = (await pool.query('SELECT * FROM users WHERE id=$1', [req.me.id])).rows[0];
  const v = { headline: d.headline, bio: d.bio, theme: d.theme, bg_color: d.bg_color, border_color: d.border_color, accent_color: d.accent_color,
    box_bg_color: d.box_bg_color, featured_thread_id: null, guestbook_enabled: req.body.guestbook === 'on' };
  const p = THEMES[d.theme];
  if (p) Object.assign(v, { bg_color: p.bg, border_color: p.border, accent_color: p.accent, box_bg_color: p.box });
  const fid = parseInt(d.featured_thread_id, 10);
  if (Number.isSafeInteger(fid) && (await pool.query('SELECT 1 FROM threads WHERE id=$1 AND user_id=$2', [fid, req.me.id])).rowCount) v.featured_thread_id = fid;
  const uploaded = [], old = [];
  try {
    for (const c of IMGS) {
      const f = (req.files?.[c.file] || [])[0];
      const pasted = c.paste ? String(req.body[c.col + '_url'] || '').trim() : '';
      const oldId = u[c.col + '_public_id'];
      if (f) {
        if (!cloud.enabled()) throw Object.assign(new Error('Image uploads are not configured on this server.'), { status: 503 });
        const r = await cloud.upload(f.buffer, { folder: c.folder, transformation: c.t });
        uploaded.push(r.id); v[c.col + '_url'] = r.url; v[c.col + '_public_id'] = r.id; if (oldId) old.push(oldId);
      } else if (pasted && pasted !== u[c.col + '_url']) {
        v[c.col + '_url'] = httpsUrl(pasted); v[c.col + '_public_id'] = null; if (oldId) old.push(oldId);
      } else if (c.paste && req.body['clear_' + c.col] === 'on') {
        v[c.col + '_url'] = null; v[c.col + '_public_id'] = null; if (oldId) old.push(oldId);
      }
    }
    const keys = Object.keys(v); // column names come from code only, values are parameterized
    await pool.query(`UPDATE users SET ${keys.map((k, i) => k + '=$' + (i + 1)).join(',')} WHERE id=$${keys.length + 1}`, [...keys.map(k => v[k]), req.me.id]);
  } catch (e) { await Promise.all(uploaded.map(cloud.destroy)); throw e; }
  await Promise.all(old.map(cloud.destroy)); // remove replaced/cleared assets from Cloudinary
  flash(req, 'Settings saved.');
  res.redirect('/user/' + req.me.username);
});

// ---------- reports + admin inbox ----------
router.post('/report', need, csrf, reportLimit, async (req, res) => {
  const d = parse(z.object({ target_type: z.enum(['thread', 'reply', 'comment']), target_id: z.coerce.number().int().positive(), reason: txt(3, 200) }), req.body);
  const Q = { thread: 'SELECT id AS back FROM threads WHERE id=$1', reply: 'SELECT thread_id AS back FROM replies WHERE id=$1',
    comment: 'SELECT u.username AS back FROM channel_comments c JOIN users u ON u.id=c.channel_user_id WHERE c.id=$1' };
  const t = (await pool.query(Q[d.target_type], [d.target_id])).rows[0];
  if (!t) throw bad('That item no longer exists.');
  const r = await pool.query('INSERT INTO reports (reporter_id,target_type,target_id,reason) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [req.me.id, d.target_type, d.target_id, d.reason]);
  flash(req, r.rowCount ? 'Report sent to the admin. Thank you!' : 'You already reported that.');
  res.redirect(d.target_type === 'comment' ? '/user/' + t.back + '#comments' : '/thread/' + t.back);
});
// admin only (req.isAdmin) - moderators and everyone else get a normal 404
router.get('/admin', need, async (req, res, next) => {
  if (!req.isAdmin) return next();
  const q = await pool.query(`SELECT r.id,r.target_type,r.target_id,r.reason,r.created_at,u.username reporter,(lower(u.username)=$1) is_mod,
      t.title t_title,tu.username t_author, rp.body r_body,rp.thread_id r_thread,ru.username r_author, cc.body c_body,cu.username c_author,cch.username c_channel
    FROM reports r JOIN users u ON u.id=r.reporter_id
    LEFT JOIN threads t ON r.target_type='thread' AND t.id=r.target_id LEFT JOIN users tu ON tu.id=t.user_id
    LEFT JOIN replies rp ON r.target_type='reply' AND rp.id=r.target_id LEFT JOIN users ru ON ru.id=rp.user_id
    LEFT JOIN channel_comments cc ON r.target_type='comment' AND cc.id=r.target_id LEFT JOIN users cu ON cu.id=cc.author_id LEFT JOIN users cch ON cch.id=cc.channel_user_id
    ORDER BY (lower(u.username)=$1) DESC, r.created_at DESC LIMIT 100`, [MOD]);
  const reports = q.rows.map(r => {
    const x = r.target_type === 'thread' ? { text: r.t_title, author: r.t_author, link: '/thread/' + r.target_id }
      : r.target_type === 'reply' ? { text: r.r_body, author: r.r_author, link: '/thread/' + r.r_thread }
      : { text: r.c_body, author: r.c_author, link: '/user/' + r.c_channel + '#comments' };
    return { ...r, gone: x.text == null, preview: String(x.text || '').slice(0, 300), author: x.author, link: x.link };
  });
  res.render('admin', { title: 'Admin Inbox', reports });
});
router.post('/admin/report/:id/dismiss', need, csrf, async (req, res, next) => {
  const id = pid(req); if (!req.isAdmin || !id) return next();
  await pool.query('DELETE FROM reports WHERE id=$1', [id]);
  res.redirect('/admin');
});
router.post('/admin/report/:id/delete', need, csrf, async (req, res, next) => {
  const id = pid(req); if (!req.isAdmin || !id) return next();
  const rp = (await pool.query('SELECT target_type,target_id FROM reports WHERE id=$1', [id])).rows[0];
  if (!rp) return res.redirect('/admin');
  if (rp.target_type === 'thread') {
    const r = await pool.query('DELETE FROM threads WHERE id=$1 RETURNING image_public_id,video_key', [rp.target_id]);
    if (r.rows[0]) await Promise.all([cloud.destroy(r.rows[0].image_public_id), r2.destroy(r.rows[0].video_key)]);
  } else if (rp.target_type === 'reply') await pool.query('DELETE FROM replies WHERE id=$1', [rp.target_id]);
  else await pool.query('DELETE FROM channel_comments WHERE id=$1', [rp.target_id]);
  await pool.query('DELETE FROM reports WHERE target_type=$1 AND target_id=$2', [rp.target_type, rp.target_id]);
  flash(req, 'Content deleted and reports cleared.');
  res.redirect('/admin');
});

router._t = { sniffVideo };
module.exports = router;
