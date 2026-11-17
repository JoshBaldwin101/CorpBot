CREATE TABLE discord_users (
  user_id TEXT PRIMARY KEY,
  username TEXT,
  global_name TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE guilds (
  guild_id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('pending_setup', 'active', 'removed')),
  installed_at TEXT NOT NULL,
  removed_at TEXT,
  name TEXT
);

CREATE TABLE guild_settings (
  guild_id TEXT PRIMARY KEY REFERENCES guilds (guild_id),
  work_enabled INTEGER NOT NULL CHECK (work_enabled IN (0, 1)),
  work_min INTEGER NOT NULL,
  work_max INTEGER NOT NULL,
  work_cooldown_seconds INTEGER NOT NULL,
  transfers_enabled INTEGER NOT NULL CHECK (transfers_enabled IN (0, 1)),
  companies_enabled INTEGER NOT NULL CHECK (companies_enabled IN (0, 1)),
  currency_name TEXT NOT NULL,
  currency_symbol TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (work_min >= 0 AND work_max >= 0 AND work_min <= work_max),
  CHECK (work_cooldown_seconds >= 0)
);

CREATE TABLE universe_members (
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, user_id),
  FOREIGN KEY (guild_id) REFERENCES guilds (guild_id),
  FOREIGN KEY (user_id) REFERENCES discord_users (user_id)
);

CREATE TABLE companies (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  founder_user_id TEXT NOT NULL,
  ceo_user_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'dissolved')),
  listing_status TEXT NOT NULL DEFAULT 'private' CHECK (listing_status IN ('private', 'public')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, id),
  UNIQUE (guild_id, normalized_name),
  FOREIGN KEY (guild_id, founder_user_id) REFERENCES universe_members (guild_id, user_id),
  FOREIGN KEY (guild_id, ceo_user_id) REFERENCES universe_members (guild_id, user_id)
);

CREATE TABLE accounts (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('user_wallet', 'company_treasury', 'company_payroll_reserve', 'system_issuance', 'system_sink')),
  owner_user_id TEXT,
  owner_company_id TEXT,
  balance INTEGER NOT NULL,
  PRIMARY KEY (guild_id, id),
  FOREIGN KEY (guild_id) REFERENCES guilds (guild_id),
  FOREIGN KEY (guild_id, owner_user_id) REFERENCES universe_members (guild_id, user_id),
  FOREIGN KEY (guild_id, owner_company_id) REFERENCES companies (guild_id, id),
  CHECK (
    (kind = 'user_wallet' AND owner_user_id IS NOT NULL AND owner_company_id IS NULL)
    OR (kind IN ('company_treasury', 'company_payroll_reserve') AND owner_company_id IS NOT NULL AND owner_user_id IS NULL)
    OR (kind IN ('system_issuance', 'system_sink') AND owner_user_id IS NULL AND owner_company_id IS NULL)
  ),
  CHECK (kind IN ('system_issuance', 'system_sink') OR balance >= 0)
);

CREATE UNIQUE INDEX accounts_user_kind ON accounts (guild_id, owner_user_id, kind) WHERE owner_user_id IS NOT NULL;
CREATE UNIQUE INDEX accounts_company_kind ON accounts (guild_id, owner_company_id, kind) WHERE owner_company_id IS NOT NULL;
CREATE UNIQUE INDEX accounts_system_kind ON accounts (guild_id, kind) WHERE kind IN ('system_issuance', 'system_sink');

CREATE TABLE ledger_transactions (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  actor_user_id TEXT,
  operation_type TEXT NOT NULL,
  created_at TEXT NOT NULL,
  context_json TEXT NOT NULL,
  result_json TEXT NOT NULL,
  PRIMARY KEY (guild_id, id),
  UNIQUE (guild_id, idempotency_key),
  FOREIGN KEY (guild_id) REFERENCES guilds (guild_id)
);

CREATE TABLE ledger_entries (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  transaction_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  delta INTEGER NOT NULL CHECK (delta <> 0),
  PRIMARY KEY (guild_id, id),
  FOREIGN KEY (guild_id, transaction_id) REFERENCES ledger_transactions (guild_id, id),
  FOREIGN KEY (guild_id, account_id) REFERENCES accounts (guild_id, id)
);

CREATE INDEX ledger_entries_account ON ledger_entries (guild_id, account_id);
CREATE INDEX ledger_transactions_created ON ledger_transactions (guild_id, created_at);

CREATE TRIGGER ledger_transactions_no_update
BEFORE UPDATE ON ledger_transactions
BEGIN
  SELECT RAISE(ABORT, 'ledger_transactions are append-only');
END;

CREATE TRIGGER ledger_transactions_no_delete
BEFORE DELETE ON ledger_transactions
BEGIN
  SELECT RAISE(ABORT, 'ledger_transactions are append-only');
END;

CREATE TRIGGER ledger_entries_no_update
BEFORE UPDATE ON ledger_entries
BEGIN
  SELECT RAISE(ABORT, 'ledger_entries are append-only');
END;

CREATE TRIGGER ledger_entries_no_delete
BEFORE DELETE ON ledger_entries
BEGIN
  SELECT RAISE(ABORT, 'ledger_entries are append-only');
END;

CREATE TABLE work_cooldowns (
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  next_eligible_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, user_id),
  FOREIGN KEY (guild_id, user_id) REFERENCES universe_members (guild_id, user_id)
);

CREATE TABLE company_memberships (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'left')),
  joined_at TEXT NOT NULL,
  left_at TEXT,
  PRIMARY KEY (guild_id, id),
  FOREIGN KEY (guild_id, company_id) REFERENCES companies (guild_id, id),
  FOREIGN KEY (guild_id, user_id) REFERENCES universe_members (guild_id, user_id)
);

CREATE UNIQUE INDEX company_memberships_one_active
  ON company_memberships (guild_id, company_id, user_id)
  WHERE status = 'active';

CREATE INDEX company_memberships_user ON company_memberships (guild_id, user_id, status);

CREATE TABLE company_share_classes (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  class_name TEXT NOT NULL CHECK (class_name = 'common'),
  issued INTEGER NOT NULL CHECK (issued >= 0),
  authorized_max INTEGER,
  PRIMARY KEY (guild_id, id),
  UNIQUE (guild_id, company_id, class_name),
  FOREIGN KEY (guild_id, company_id) REFERENCES companies (guild_id, id)
);

CREATE TABLE share_holdings (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  share_class_id TEXT NOT NULL,
  holder_type TEXT NOT NULL CHECK (holder_type IN ('user', 'company')),
  holder_user_id TEXT,
  holder_company_id TEXT,
  shares INTEGER NOT NULL CHECK (shares >= 0),
  PRIMARY KEY (guild_id, id),
  FOREIGN KEY (guild_id, company_id) REFERENCES companies (guild_id, id),
  FOREIGN KEY (guild_id, share_class_id) REFERENCES company_share_classes (guild_id, id),
  FOREIGN KEY (guild_id, holder_user_id) REFERENCES universe_members (guild_id, user_id),
  FOREIGN KEY (guild_id, holder_company_id) REFERENCES companies (guild_id, id),
  CHECK (
    (holder_type = 'user' AND holder_user_id IS NOT NULL AND holder_company_id IS NULL)
    OR (holder_type = 'company' AND holder_company_id IS NOT NULL AND holder_user_id IS NULL)
  ),
  CHECK (holder_company_id IS NULL OR holder_company_id <> company_id)
);

CREATE UNIQUE INDEX share_holdings_user
  ON share_holdings (guild_id, share_class_id, holder_user_id)
  WHERE holder_user_id IS NOT NULL;

CREATE UNIQUE INDEX share_holdings_company
  ON share_holdings (guild_id, share_class_id, holder_company_id)
  WHERE holder_company_id IS NOT NULL;

CREATE TABLE audit_events (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  actor_user_id TEXT,
  action TEXT NOT NULL,
  subject_type TEXT NOT NULL,
  subject_id TEXT,
  detail_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, id),
  FOREIGN KEY (guild_id) REFERENCES guilds (guild_id)
);

CREATE TABLE web_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  username TEXT,
  global_name TEXT,
  guilds_json TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES discord_users (user_id)
);

CREATE TABLE operation_receipts (
  guild_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, idempotency_key),
  FOREIGN KEY (guild_id) REFERENCES guilds (guild_id)
);
