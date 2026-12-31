CREATE TABLE cargo_intervals (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('voice', 'stream', 'witness')),
  status TEXT NOT NULL CHECK (status IN ('present', 'absent', 'unknown')),
  channel_id TEXT,
  channel_name TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  PRIMARY KEY (guild_id, id)
);

CREATE INDEX cargo_intervals_run ON cargo_intervals (guild_id, run_id, started_at);

CREATE TABLE cargo_streamers (
  guild_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  user_id TEXT,
  stream_link TEXT,
  chosen_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, run_id)
);

CREATE TABLE cargo_attendance_notes (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  author_user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('claim', 'verification')),
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, id)
);

CREATE TABLE cargo_tracker (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  heartbeat_at TEXT NOT NULL,
  connection_id TEXT
);
