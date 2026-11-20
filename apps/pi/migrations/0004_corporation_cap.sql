ALTER TABLE guild_settings ADD COLUMN corporation_cap INTEGER NOT NULL DEFAULT 100 CHECK (corporation_cap >= 0 AND corporation_cap <= 1000000);
