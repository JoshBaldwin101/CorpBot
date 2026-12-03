ALTER TABLE guild_settings ADD COLUMN member_cap INTEGER NOT NULL DEFAULT 100 CHECK (member_cap >= 1 AND member_cap <= 1000000);
