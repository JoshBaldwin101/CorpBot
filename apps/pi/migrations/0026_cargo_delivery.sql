-- Additive cargo delivery recovery. Previous releases ignore the new columns.
-- Do not raise the compatibility floor.

ALTER TABLE cargo_runs ADD COLUMN forum_starter_message_id TEXT;
ALTER TABLE cargo_outbox ADD COLUMN event_key TEXT;

CREATE UNIQUE INDEX cargo_outbox_event_key
  ON cargo_outbox (guild_id, event_key)
  WHERE event_key IS NOT NULL;
