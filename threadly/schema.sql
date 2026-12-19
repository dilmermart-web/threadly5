CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username VARCHAR(20) NOT NULL,
  password_hash TEXT NOT NULL,
  headline VARCHAR(100) NOT NULL DEFAULT '',
  bio VARCHAR(1000) NOT NULL DEFAULT '',
  avatar_url TEXT, avatar_public_id TEXT,
  theme VARCHAR(10) NOT NULL DEFAULT 'classic',
  bg_color CHAR(7) NOT NULL DEFAULT '#EEF3FA',
  border_color CHAR(7) NOT NULL DEFAULT '#99B3D9',
  accent_color CHAR(7) NOT NULL DEFAULT '#0033CC',
  featured_thread_id INT,
  guestbook_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower ON users (lower(username));

CREATE TABLE IF NOT EXISTS categories (
  id SERIAL PRIMARY KEY, slug VARCHAR(40) UNIQUE NOT NULL, name VARCHAR(60) NOT NULL, icon VARCHAR(8) NOT NULL
);
CREATE TABLE IF NOT EXISTS threads (
  id SERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category_id INT NOT NULL REFERENCES categories(id),
  title VARCHAR(120) NOT NULL,
  body VARCHAR(3000) NOT NULL,
  image_url TEXT, image_public_id TEXT,
  views INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS threads_created ON threads (created_at DESC);
CREATE INDEX IF NOT EXISTS threads_views ON threads (views DESC);
CREATE INDEX IF NOT EXISTS threads_user ON threads (user_id);
CREATE INDEX IF NOT EXISTS threads_cat ON threads (category_id);
CREATE TABLE IF NOT EXISTS replies (
  id SERIAL PRIMARY KEY,
  thread_id INT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body VARCHAR(3000) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS replies_thread ON replies (thread_id, created_at);
CREATE INDEX IF NOT EXISTS replies_user ON replies (user_id);
CREATE TABLE IF NOT EXISTS ratings (
  thread_id INT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  stars SMALLINT NOT NULL CHECK (stars BETWEEN 1 AND 5),
  PRIMARY KEY (thread_id, user_id)
);
CREATE TABLE IF NOT EXISTS channel_comments (
  id SERIAL PRIMARY KEY,
  channel_user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  author_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body VARCHAR(500) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS comments_channel ON channel_comments (channel_user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS session (
  sid VARCHAR NOT NULL PRIMARY KEY, sess JSON NOT NULL, expire TIMESTAMP(6) NOT NULL
);
CREATE INDEX IF NOT EXISTS session_expire ON session (expire);

-- Friends (one row per relationship; user_id = who sent the request)
CREATE TABLE IF NOT EXISTS friends (
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  friend_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status VARCHAR(10) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, friend_id),
  CHECK (user_id <> friend_id)
);
-- only one row per pair, whichever direction the request went
CREATE UNIQUE INDEX IF NOT EXISTS friends_pair ON friends (LEAST(user_id, friend_id), GREATEST(user_id, friend_id));
CREATE INDEX IF NOT EXISTS friends_friend ON friends (friend_id, status);

-- Advanced profile customization (safe to re-run; existing users keep all data)
ALTER TABLE users ADD COLUMN IF NOT EXISTS bg_image_url TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS bg_image_public_id TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS box_bg_color CHAR(7) DEFAULT '#FFFFFF';
ALTER TABLE users ADD COLUMN IF NOT EXISTS box_image_url TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS box_image_public_id TEXT;
-- channels that already use the Dark Mode preset keep their dark boxes
UPDATE users SET box_bg_color = '#262626' WHERE theme = 'dark' AND box_bg_color = '#FFFFFF';

-- Categories (the site needs these)
INSERT INTO categories (slug,name,icon) VALUES
 ('general','General Discussion','💬'),('tech','Tech & Coding','💻'),('gaming','Gaming','🎮'),
 ('music-movies','Music & Movies','🎵'),('random','Random & Off-Topic','🎲')
ON CONFLICT (slug) DO NOTHING;

-- No starter content: remove the old seed threads if they exist
DELETE FROM threads WHERE user_id = (SELECT id FROM users WHERE username = 'threadly_team');

-- ===== Broadcast Update v2.0 =====
-- Video threads (clips live on Cloudflare R2; the optional poster thumbnail reuses image_url/image_public_id on Cloudinary)
ALTER TABLE threads ADD COLUMN IF NOT EXISTS media_type VARCHAR(10) NOT NULL DEFAULT 'image';
ALTER TABLE threads ADD COLUMN IF NOT EXISTS video_url TEXT;
ALTER TABLE threads ADD COLUMN IF NOT EXISTS video_key TEXT;
ALTER TABLE threads ADD COLUMN IF NOT EXISTS duration_sec SMALLINT;
CREATE INDEX IF NOT EXISTS threads_media ON threads (media_type, created_at DESC);

-- Reports sent to the admin inbox
CREATE TABLE IF NOT EXISTS reports (
  id SERIAL PRIMARY KEY,
  reporter_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type VARCHAR(10) NOT NULL CHECK (target_type IN ('thread','reply','comment')),
  target_id INT NOT NULL,
  reason VARCHAR(200) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS reports_once ON reports (reporter_id, target_type, target_id);
CREATE INDEX IF NOT EXISTS reports_created ON reports (created_at DESC);
