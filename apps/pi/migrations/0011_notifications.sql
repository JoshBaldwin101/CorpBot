CREATE TABLE notifications (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  recipient_user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  interactive INTEGER NOT NULL CHECK (interactive IN (0, 1)),
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  icon TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  subject_type TEXT,
  subject_id TEXT,
  dedupe_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  read_at TEXT,
  resolution TEXT,
  resolved_at TEXT,
  resolved_via TEXT,
  state_revision INTEGER NOT NULL DEFAULT 1 CHECK (state_revision >= 1),
  PRIMARY KEY (guild_id, id),
  UNIQUE (guild_id, recipient_user_id, dedupe_key),
  FOREIGN KEY (guild_id, recipient_user_id) REFERENCES universe_members (guild_id, user_id),
  CHECK (resolution IS NULL OR length(resolution) > 0),
  CHECK (resolved_via IS NULL OR resolved_via IN ('discord', 'web', 'system')),
  CHECK (
    (resolution IS NULL AND resolved_at IS NULL AND resolved_via IS NULL)
    OR (resolution IS NOT NULL AND resolved_at IS NOT NULL AND resolved_via IS NOT NULL)
  )
);

CREATE INDEX notifications_recipient_created
  ON notifications (guild_id, recipient_user_id, created_at DESC, id DESC);

CREATE INDEX notifications_unread
  ON notifications (guild_id, recipient_user_id)
  WHERE read_at IS NULL;

CREATE INDEX notifications_due
  ON notifications (expires_at)
  WHERE resolution IS NULL AND expires_at IS NOT NULL;

CREATE TABLE notification_deliveries (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  notification_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel = 'discord_dm'),
  status TEXT NOT NULL CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'skipped')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at TEXT,
  lease_owner TEXT,
  lease_expires_at TEXT,
  last_error TEXT,
  discord_channel_id TEXT,
  discord_message_id TEXT,
  sent_at TEXT,
  rendered_revision INTEGER NOT NULL DEFAULT 0 CHECK (rendered_revision >= 0),
  sync_attempts INTEGER NOT NULL DEFAULT 0 CHECK (sync_attempts >= 0),
  sync_next_attempt_at TEXT,
  PRIMARY KEY (guild_id, id),
  UNIQUE (guild_id, notification_id, channel),
  FOREIGN KEY (guild_id, notification_id) REFERENCES notifications (guild_id, id)
);

CREATE INDEX notification_deliveries_due
  ON notification_deliveries (next_attempt_at)
  WHERE status IN ('pending', 'sending');

CREATE INDEX notification_deliveries_sync
  ON notification_deliveries (sync_next_attempt_at)
  WHERE status = 'sent';

CREATE TABLE job_offers (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  offered_by_user_id TEXT NOT NULL,
  recipient_user_id TEXT NOT NULL,
  wage INTEGER NOT NULL CHECK (wage >= 0),
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'declined', 'expired', 'rescinded')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  resolved_at TEXT,
  resulting_membership_id TEXT,
  notification_id TEXT NOT NULL,
  PRIMARY KEY (guild_id, id),
  FOREIGN KEY (guild_id, company_id) REFERENCES companies (guild_id, id),
  FOREIGN KEY (guild_id, offered_by_user_id) REFERENCES universe_members (guild_id, user_id),
  FOREIGN KEY (guild_id, recipient_user_id) REFERENCES universe_members (guild_id, user_id),
  FOREIGN KEY (guild_id, notification_id) REFERENCES notifications (guild_id, id),
  FOREIGN KEY (guild_id, resulting_membership_id) REFERENCES company_memberships (guild_id, id),
  CHECK (
    (status = 'pending' AND resolved_at IS NULL AND resulting_membership_id IS NULL)
    OR (status = 'accepted' AND resolved_at IS NOT NULL AND resulting_membership_id IS NOT NULL)
    OR (status IN ('declined', 'expired', 'rescinded') AND resolved_at IS NOT NULL AND resulting_membership_id IS NULL)
  )
);

CREATE UNIQUE INDEX job_offers_one_pending
  ON job_offers (guild_id, company_id, recipient_user_id)
  WHERE status = 'pending';
