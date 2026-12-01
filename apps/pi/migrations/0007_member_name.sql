ALTER TABLE guild_settings ADD COLUMN member_name TEXT NOT NULL DEFAULT 'display_name'
  CHECK (member_name IN ('display_name', 'nickname', 'username'));

ALTER TABLE universe_members ADD COLUMN nickname TEXT;
