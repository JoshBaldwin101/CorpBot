-- NULL: the avatar hash has not been captured yet.
-- Empty string: Discord reports no custom avatar.
-- Otherwise: the avatar hash.
ALTER TABLE discord_users ADD COLUMN avatar TEXT;
