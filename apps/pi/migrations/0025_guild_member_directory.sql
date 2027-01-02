-- Additive guild discovery roster. Previous releases ignore these tables.
-- Do not raise the compatibility floor.
-- Discovery rows are not wallets, employment, or universe membership.

CREATE TABLE guild_member_directory (
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  username TEXT NOT NULL,
  global_name TEXT,
  nickname TEXT,
  avatar TEXT,
  guild_avatar TEXT,
  bot INTEGER NOT NULL CHECK (bot IN (0, 1)),
  pending INTEGER NOT NULL CHECK (pending IN (0, 1)),
  updated_at TEXT NOT NULL,
  revision INTEGER NOT NULL,
  seen_sync_id TEXT,
  PRIMARY KEY (guild_id, user_id)
);

CREATE TABLE guild_member_sync (
  guild_id TEXT PRIMARY KEY,
  sync_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('idle', 'running', 'complete', 'failed')),
  started_revision INTEGER NOT NULL DEFAULT 0,
  completed_at TEXT
);

CREATE TABLE guild_member_tombstones (
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  left_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, user_id)
);

CREATE TABLE guild_member_clock (
  guild_id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL
);

CREATE INDEX guild_member_directory_guild_username ON guild_member_directory (guild_id, username);
