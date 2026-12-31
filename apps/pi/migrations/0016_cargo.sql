CREATE TABLE cargo_settings (
  guild_id TEXT PRIMARY KEY REFERENCES guilds (guild_id),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  reviewer_role_id TEXT,
  announcement_channel_id TEXT,
  forum_channel_id TEXT,
  forum_tag_ids TEXT NOT NULL DEFAULT '[]',
  voice_channel_mode TEXT NOT NULL DEFAULT 'all' CHECK (voice_channel_mode IN ('all', 'listed')),
  voice_channel_ids TEXT NOT NULL DEFAULT '[]',
  current_ruleset_id TEXT,
  next_voyage_number INTEGER NOT NULL DEFAULT 1 CHECK (next_voyage_number >= 1),
  command_id TEXT,
  command_hash TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_at TEXT NOT NULL
);

CREATE TABLE cargo_ports (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  abbreviation TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (guild_id, id),
  UNIQUE (guild_id, name),
  FOREIGN KEY (guild_id) REFERENCES cargo_settings (guild_id)
);

CREATE TABLE cargo_rulesets (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  label TEXT NOT NULL,
  rates_json TEXT NOT NULL,
  bonuses_json TEXT NOT NULL,
  limits_json TEXT NOT NULL,
  creator_user_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, id),
  FOREIGN KEY (guild_id) REFERENCES cargo_settings (guild_id)
);

CREATE TABLE cargo_vessels (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  propulsion TEXT NOT NULL CHECK (propulsion IN ('diesel', 'steam', 'sail')),
  auxiliary_engine INTEGER NOT NULL DEFAULT 0 CHECK (auxiliary_engine IN (0, 1)),
  company_id TEXT,
  registration_status TEXT NOT NULL CHECK (registration_status IN ('registered', 'pending', 'unregistered')),
  navigation_aids INTEGER NOT NULL DEFAULT 0 CHECK (navigation_aids IN (0, 1)),
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, id),
  FOREIGN KEY (guild_id, owner_user_id) REFERENCES universe_members (guild_id, user_id)
);

CREATE TABLE cargo_runs (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  number INTEGER NOT NULL CHECK (number >= 1),
  owner_user_id TEXT NOT NULL,
  vessel_id TEXT,
  vessel_snapshot_json TEXT NOT NULL,
  from_port_id TEXT NOT NULL,
  to_port_id TEXT NOT NULL,
  from_port_name TEXT NOT NULL,
  to_port_name TEXT NOT NULL,
  cargo_types_json TEXT NOT NULL,
  custom_car INTEGER NOT NULL DEFAULT 0 CHECK (custom_car IN (0, 1)),
  state TEXT NOT NULL CHECK (state IN ('active', 'paused', 'ended', 'submitted', 'paid', 'denied', 'loss_recorded', 'cancelled', 'reversed')),
  outcome TEXT CHECK (outcome IS NULL OR outcome IN ('delivered', 'sunk', 'abandoned', 'cargo_lost', 'cancel_request')),
  departure TEXT NOT NULL DEFAULT 'unknown' CHECK (departure IN ('yes', 'no', 'unknown')),
  departure_source TEXT CHECK (departure_source IS NULL OR departure_source IN ('evidence', 'reviewer', 'cancel')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  edit_version INTEGER NOT NULL DEFAULT 1 CHECK (edit_version >= 1),
  ruleset_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  submitted_at TEXT,
  closed_at TEXT,
  travelled_metres INTEGER,
  direct_metres INTEGER,
  max_speed_hundredths INTEGER,
  avg_speed_hundredths INTEGER,
  declarations_json TEXT NOT NULL DEFAULT '[]',
  attendance_json TEXT,
  attendance_verified_by TEXT,
  attendance_verified_at TEXT,
  attendance_verified_how TEXT,
  distance_bonus_removed INTEGER NOT NULL DEFAULT 0 CHECK (distance_bonus_removed IN (0, 1)),
  distance_bonus_reason TEXT,
  sail_bonus_removed INTEGER NOT NULL DEFAULT 0 CHECK (sail_bonus_removed IN (0, 1)),
  payout INTEGER,
  breakdown_json TEXT,
  payout_tx_id TEXT,
  reversal_tx_id TEXT,
  overdue_notified INTEGER NOT NULL DEFAULT 0 CHECK (overdue_notified IN (0, 1)),
  photos_purged_at TEXT,
  cancel_reason TEXT,
  player_statement TEXT,
  PRIMARY KEY (guild_id, id),
  UNIQUE (guild_id, number),
  UNIQUE (guild_id, payout_tx_id),
  UNIQUE (guild_id, reversal_tx_id),
  FOREIGN KEY (guild_id, owner_user_id) REFERENCES universe_members (guild_id, user_id),
  FOREIGN KEY (guild_id, ruleset_id) REFERENCES cargo_rulesets (guild_id, id),
  CHECK (
    (state IN ('paid', 'reversed') AND payout_tx_id IS NOT NULL)
    OR (state NOT IN ('paid', 'reversed') AND payout_tx_id IS NULL)
  ),
  CHECK (
    (state = 'reversed' AND reversal_tx_id IS NOT NULL)
    OR (state <> 'reversed' AND reversal_tx_id IS NULL)
  )
);

CREATE UNIQUE INDEX cargo_runs_one_active ON cargo_runs (guild_id, owner_user_id) WHERE state = 'active';
CREATE INDEX cargo_runs_owner ON cargo_runs (guild_id, owner_user_id, started_at);
CREATE INDEX cargo_runs_state ON cargo_runs (guild_id, state, submitted_at);

CREATE TABLE cargo_lines (
  guild_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  cargo_type TEXT NOT NULL CHECK (cargo_type IN ('coal', 'oil', 'large_crate', 'small_crate', 'car', 'log_10m', 'log_5m')),
  loaded INTEGER CHECK (loaded IS NULL OR loaded >= 0),
  delivered INTEGER CHECK (delivered IS NULL OR delivered >= 0),
  lost INTEGER CHECK (lost IS NULL OR lost >= 0),
  PRIMARY KEY (guild_id, run_id, cargo_type),
  FOREIGN KEY (guild_id, run_id) REFERENCES cargo_runs (guild_id, id),
  CHECK (
    loaded IS NULL OR delivered IS NULL OR lost IS NULL OR loaded = delivered + lost
  )
);

CREATE TABLE cargo_events (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  actor_user_id TEXT,
  action TEXT NOT NULL,
  visibility TEXT NOT NULL CHECK (visibility IN ('player', 'reviewer', 'internal')),
  details_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, id),
  FOREIGN KEY (guild_id, run_id) REFERENCES cargo_runs (guild_id, id)
);

CREATE TRIGGER cargo_events_no_update
BEFORE UPDATE ON cargo_events
BEGIN
  SELECT RAISE(ABORT, 'cargo_events are append-only');
END;

CREATE TRIGGER cargo_events_no_delete
BEFORE DELETE ON cargo_events
BEGIN
  SELECT RAISE(ABORT, 'cargo_events are append-only');
END;

CREATE TABLE cargo_evidence (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  path TEXT NOT NULL,
  thumb_path TEXT,
  source_hash TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  category TEXT NOT NULL,
  cargo_type TEXT CHECK (cargo_type IS NULL OR cargo_type IN ('coal', 'oil', 'large_crate', 'small_crate', 'car', 'log_10m', 'log_5m')),
  uploader_user_id TEXT NOT NULL,
  finding_id TEXT,
  evidence_request_id TEXT,
  reviewer_only INTEGER NOT NULL DEFAULT 0 CHECK (reviewer_only IN (0, 1)),
  resized INTEGER NOT NULL DEFAULT 0 CHECK (resized IN (0, 1)),
  removed INTEGER NOT NULL DEFAULT 0 CHECK (removed IN (0, 1)),
  reading_status TEXT NOT NULL DEFAULT 'none' CHECK (reading_status IN ('none', 'pending', 'done', 'failed', 'cancelled')),
  reading_attempts INTEGER NOT NULL DEFAULT 0,
  purge_at TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, id),
  FOREIGN KEY (guild_id, run_id) REFERENCES cargo_runs (guild_id, id)
);

CREATE UNIQUE INDEX cargo_evidence_dedupe ON cargo_evidence (guild_id, run_id, category, IFNULL(finding_id, ''), source_hash);

CREATE TABLE cargo_readings (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  field TEXT NOT NULL,
  value TEXT,
  source TEXT NOT NULL CHECK (source IN ('ai', 'player', 'reviewer')),
  evidence_id TEXT,
  uncertain INTEGER NOT NULL DEFAULT 0 CHECK (uncertain IN (0, 1)),
  actor_user_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, id),
  FOREIGN KEY (guild_id, run_id) REFERENCES cargo_runs (guild_id, id)
);

CREATE TRIGGER cargo_readings_no_update
BEFORE UPDATE ON cargo_readings
BEGIN
  SELECT RAISE(ABORT, 'cargo_readings are append-only');
END;

CREATE TRIGGER cargo_readings_no_delete
BEFORE DELETE ON cargo_readings
BEGIN
  SELECT RAISE(ABORT, 'cargo_readings are append-only');
END;

CREATE TABLE cargo_findings (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  class TEXT NOT NULL CHECK (class IN ('check', 'blocking', 'discretionary', 'adjusting', 'information')),
  source TEXT NOT NULL CHECK (source IN ('automatic', 'player', 'reviewer')),
  status TEXT NOT NULL CHECK (status IN ('open', 'confirmed', 'excepted', 'dismissed', 'superseded')),
  internal_note TEXT,
  player_message TEXT,
  resolver_user_id TEXT,
  reason TEXT,
  values_hash TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, id),
  FOREIGN KEY (guild_id, run_id) REFERENCES cargo_runs (guild_id, id)
);

CREATE INDEX cargo_findings_run ON cargo_findings (guild_id, run_id, status);

CREATE TABLE cargo_evidence_requests (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'answered', 'withdrawn', 'resolved', 'closed')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, id),
  FOREIGN KEY (guild_id, run_id) REFERENCES cargo_runs (guild_id, id)
);

CREATE UNIQUE INDEX cargo_evidence_requests_one_open ON cargo_evidence_requests (guild_id, run_id) WHERE status IN ('open', 'answered');

CREATE TABLE cargo_evidence_request_messages (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  author_user_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('reviewer', 'player')),
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, id),
  FOREIGN KEY (guild_id, request_id) REFERENCES cargo_evidence_requests (guild_id, id),
  FOREIGN KEY (guild_id, run_id) REFERENCES cargo_runs (guild_id, id)
);

CREATE TABLE cargo_outbox (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  run_id TEXT,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'held')),
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_until TEXT,
  discord_id TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, id)
);

CREATE TABLE cargo_consents (
  user_id TEXT PRIMARY KEY,
  notice_version TEXT NOT NULL,
  accepted INTEGER NOT NULL CHECK (accepted IN (0, 1)),
  withdrawn INTEGER NOT NULL DEFAULT 0 CHECK (withdrawn IN (0, 1)),
  updated_at TEXT NOT NULL
);
