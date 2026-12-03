ALTER TABLE guild_settings ADD COLUMN corporate_revenue_rate_bps INTEGER NOT NULL DEFAULT 0 CHECK (corporate_revenue_rate_bps >= 0 AND corporate_revenue_rate_bps <= 10000);

CREATE TABLE work_employers (
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  company_id TEXT,
  PRIMARY KEY (guild_id, user_id),
  FOREIGN KEY (guild_id, user_id) REFERENCES universe_members (guild_id, user_id),
  FOREIGN KEY (guild_id, company_id) REFERENCES companies (guild_id, id)
);
