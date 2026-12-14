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

-- Seed data (idempotent)
INSERT INTO categories (slug,name,icon) VALUES
 ('general','General Discussion','💬'),('tech','Tech & Coding','💻'),('gaming','Gaming','🎮'),
 ('music-movies','Music & Movies','🎵'),('random','Random & Off-Topic','🎲')
ON CONFLICT (slug) DO NOTHING;
-- password hash '!' can never match: the seed account cannot be logged into
INSERT INTO users (username,password_hash,headline,bio) VALUES
 ('threadly_team','!','Official Threadly crew','Welcome to Threadly! Broadcast your thoughts.')
ON CONFLICT DO NOTHING;
INSERT INTO threads (user_id,category_id,title,body,views)
SELECT u.id,c.id,v.title,v.body,v.views FROM (VALUES
 ('general','Welcome to Threadly - introduce yourself!','Hello world! Threadly is a place to broadcast your thoughts. Say hi, tell us what you are into, and rate the threads you like.',42),
 ('tech','What was your first programming language?','Mine was BASIC on a beige box in 2001. What did you start with, and do you still use it?',27),
 ('music-movies','Best albums of 2006?','Take a trip back: which records were on repeat for you back then? Rate this thread if you remember them too.',15)
) AS v(cat,title,body,views)
JOIN categories c ON c.slug=v.cat JOIN users u ON u.username='threadly_team'
WHERE NOT EXISTS (SELECT 1 FROM threads);
