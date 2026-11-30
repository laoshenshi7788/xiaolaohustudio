-- 广场 D1 表结构
-- 执行：npx wrangler d1 execute plaza --remote --file=schema.sql

CREATE TABLE IF NOT EXISTS posts (
  id          TEXT PRIMARY KEY,            -- uuid
  user_id     TEXT NOT NULL,               -- discord user id
  username    TEXT NOT NULL,
  avatar      TEXT,                        -- 头像 url
  type        TEXT NOT NULL,               -- 'recipe' | 'image'
  title       TEXT NOT NULL DEFAULT '',
  content     TEXT,                        -- 图片帖的文字说明
  prompt      TEXT,                        -- 画师串配方：正向提示词
  negative    TEXT,                        -- 画师串配方：负向提示词
  artists     TEXT,                        -- 画师串配方：画师标签（逗号分隔）
  note        TEXT,                        -- 备注
  model       TEXT,                        -- 模型名
  image_key   TEXT,                        -- R2 key
  likes       INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL             -- unix 毫秒
);

CREATE TABLE IF NOT EXISTS likes (
  post_id     TEXT NOT NULL,
  user_id     TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (post_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_posts_created ON posts (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_type_created ON posts (type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_likes_user ON likes (user_id);
