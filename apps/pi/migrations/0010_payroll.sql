ALTER TABLE guild_settings ADD COLUMN pay_cycle TEXT NOT NULL DEFAULT 'daily';

ALTER TABLE company_memberships ADD COLUMN wage INTEGER NOT NULL DEFAULT 0 CHECK (wage >= 0);

CREATE TABLE payroll_cursors (
  guild_id TEXT PRIMARY KEY REFERENCES guilds (guild_id),
  last_period TEXT NOT NULL
);

INSERT INTO payroll_cursors (guild_id, last_period)
SELECT guild_id, strftime('%Y-%m-%d', 'now') FROM guilds;

CREATE TABLE payroll_runs (
  guild_id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  period TEXT NOT NULL,
  total_owed INTEGER NOT NULL CHECK (total_owed >= 0),
  total_paid INTEGER NOT NULL CHECK (total_paid >= 0 AND total_paid <= total_owed),
  created_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, company_id, period),
  FOREIGN KEY (guild_id, company_id) REFERENCES companies (guild_id, id)
);

CREATE TABLE payroll_lines (
  guild_id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  period TEXT NOT NULL,
  user_id TEXT NOT NULL,
  wage INTEGER NOT NULL CHECK (wage > 0),
  paid INTEGER NOT NULL CHECK (paid >= 0 AND paid <= wage),
  PRIMARY KEY (guild_id, company_id, period, user_id),
  FOREIGN KEY (guild_id, company_id, period) REFERENCES payroll_runs (guild_id, company_id, period),
  FOREIGN KEY (guild_id, user_id) REFERENCES universe_members (guild_id, user_id)
);
