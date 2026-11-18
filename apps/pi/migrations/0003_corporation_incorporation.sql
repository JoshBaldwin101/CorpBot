ALTER TABLE guild_settings ADD COLUMN filing_fee INTEGER NOT NULL DEFAULT 0;
ALTER TABLE guild_settings ADD COLUMN min_starting_capital INTEGER NOT NULL DEFAULT 0;
ALTER TABLE guild_settings ADD COLUMN forum_channel_id TEXT;

CREATE TABLE corporation_profiles (
  guild_id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  intro TEXT NOT NULL DEFAULT '',
  logo_id TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, company_id),
  FOREIGN KEY (guild_id, company_id) REFERENCES companies (guild_id, id)
);

CREATE TABLE corporation_logos (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  company_id TEXT,
  bytes BLOB NOT NULL,
  content_type TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, id),
  FOREIGN KEY (guild_id, company_id) REFERENCES companies (guild_id, id)
);

CREATE TABLE corporation_publications (
  guild_id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  forum_channel_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('not_published', 'pending', 'publishing', 'published', 'reconciling', 'repair_required')),
  thread_id TEXT,
  starter_message_id TEXT,
  published_revision INTEGER NOT NULL DEFAULT 0,
  published_logo_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  lease_owner TEXT,
  lease_expires_at TEXT,
  error_code TEXT,
  error_message TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, company_id),
  FOREIGN KEY (guild_id, company_id) REFERENCES companies (guild_id, id)
);

CREATE INDEX corporation_publications_due ON corporation_publications (state, next_attempt_at);

CREATE TABLE incorporation_drafts (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  username TEXT NOT NULL,
  global_name TEXT,
  name TEXT NOT NULL,
  intro TEXT NOT NULL DEFAULT '',
  deposit INTEGER NOT NULL,
  logo_id TEXT,
  quote_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'confirmed', 'cancelled')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, id),
  FOREIGN KEY (guild_id) REFERENCES guilds (guild_id)
);

CREATE UNIQUE INDEX incorporation_drafts_one_open
  ON incorporation_drafts (guild_id, user_id)
  WHERE status = 'open';
