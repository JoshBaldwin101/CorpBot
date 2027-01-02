-- Additive identity freshness clocks. Existing rows stay valid.
-- Previous releases ignore these columns. Do not raise the compatibility floor.
-- NULL timestamps mean the corresponding identity has not been captured by this clock.
ALTER TABLE discord_users ADD COLUMN profile_refreshed_at TEXT;
ALTER TABLE universe_members ADD COLUMN identity_refreshed_at TEXT;
ALTER TABLE universe_members ADD COLUMN identity_viewed_at TEXT;
ALTER TABLE universe_members ADD COLUMN identity_retry_at TEXT;
ALTER TABLE universe_members ADD COLUMN identity_fail_count INTEGER NOT NULL DEFAULT 0;
