-- NULL: the guild avatar hash has not been captured yet.
-- Empty string: Discord reports no server-specific avatar.
-- Otherwise: the guild avatar hash.
ALTER TABLE universe_members ADD COLUMN guild_avatar TEXT;
