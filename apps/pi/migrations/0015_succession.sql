CREATE TABLE succession_processes (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('ordinary', 'vacancy')),
  status TEXT NOT NULL CHECK (status IN ('active', 'closed')),
  initiator_user_id TEXT,
  started_at TEXT NOT NULL,
  vacancy_started_at TEXT,
  ended_at TEXT,
  end_reason TEXT CHECK (
    end_reason IS NULL
    OR end_reason IN ('retained', 'no_majority', 'replaced', 'filled', 'offer_failed', 'invalidated')
  ),
  public_outcome TEXT,
  ceo_before TEXT,
  ceo_after TEXT,
  PRIMARY KEY (guild_id, id),
  FOREIGN KEY (guild_id, company_id) REFERENCES companies (guild_id, id),
  FOREIGN KEY (guild_id, initiator_user_id) REFERENCES universe_members (guild_id, user_id)
);

CREATE UNIQUE INDEX succession_one_active ON succession_processes (guild_id, company_id) WHERE status = 'active';

CREATE TABLE succession_rounds (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  process_id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  round_no INTEGER NOT NULL CHECK (round_no >= 1),
  started_at TEXT NOT NULL,
  deadline_at TEXT,
  closed_at TEXT,
  close_reason TEXT CHECK (close_reason IS NULL OR close_reason IN ('majority', 'incumbent_retained', 'deadline')),
  winner_user_id TEXT,
  winner_weight INTEGER,
  outstanding INTEGER,
  threshold INTEGER,
  PRIMARY KEY (guild_id, id),
  UNIQUE (guild_id, process_id, round_no),
  FOREIGN KEY (guild_id, process_id) REFERENCES succession_processes (guild_id, id),
  FOREIGN KEY (guild_id, company_id) REFERENCES companies (guild_id, id)
);

CREATE UNIQUE INDEX succession_one_open_round ON succession_rounds (guild_id, company_id) WHERE closed_at IS NULL;

CREATE TABLE succession_ballots (
  guild_id TEXT NOT NULL,
  process_id TEXT NOT NULL,
  voter_user_id TEXT NOT NULL,
  candidate_user_id TEXT NOT NULL,
  weight INTEGER NOT NULL CHECK (weight > 0),
  PRIMARY KEY (guild_id, process_id, voter_user_id),
  FOREIGN KEY (guild_id, process_id) REFERENCES succession_processes (guild_id, id),
  FOREIGN KEY (guild_id, voter_user_id) REFERENCES universe_members (guild_id, user_id),
  FOREIGN KEY (guild_id, candidate_user_id) REFERENCES universe_members (guild_id, user_id)
);

CREATE TABLE succession_round_ballots (
  guild_id TEXT NOT NULL,
  round_id TEXT NOT NULL,
  voter_user_id TEXT NOT NULL,
  candidate_user_id TEXT NOT NULL,
  weight INTEGER NOT NULL CHECK (weight > 0),
  PRIMARY KEY (guild_id, round_id, voter_user_id),
  FOREIGN KEY (guild_id, round_id) REFERENCES succession_rounds (guild_id, id)
);

CREATE TABLE succession_exclusions (
  guild_id TEXT NOT NULL,
  process_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  offer_id TEXT NOT NULL,
  PRIMARY KEY (guild_id, process_id, user_id),
  FOREIGN KEY (guild_id, process_id) REFERENCES succession_processes (guild_id, id)
);

CREATE TABLE ceo_offers (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  process_id TEXT NOT NULL,
  round_id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  recipient_user_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'declined', 'expired', 'invalidated')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  resolved_at TEXT,
  notification_id TEXT,
  PRIMARY KEY (guild_id, id),
  UNIQUE (guild_id, round_id),
  FOREIGN KEY (guild_id, process_id) REFERENCES succession_processes (guild_id, id),
  FOREIGN KEY (guild_id, round_id) REFERENCES succession_rounds (guild_id, id),
  FOREIGN KEY (guild_id, company_id) REFERENCES companies (guild_id, id),
  FOREIGN KEY (guild_id, recipient_user_id) REFERENCES universe_members (guild_id, user_id)
);

CREATE UNIQUE INDEX ceo_offers_one_pending ON ceo_offers (guild_id, company_id) WHERE status = 'pending';

CREATE TABLE ceo_changes (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  process_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('resigned', 'appointed')),
  from_user_id TEXT,
  to_user_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, id),
  FOREIGN KEY (guild_id, company_id) REFERENCES companies (guild_id, id)
);

CREATE INDEX ceo_changes_company ON ceo_changes (guild_id, company_id, created_at);

CREATE TRIGGER succession_rounds_closed_immutable
BEFORE UPDATE ON succession_rounds
WHEN OLD.closed_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'closed rounds are immutable');
END;

CREATE TRIGGER succession_round_ballots_no_update
BEFORE UPDATE ON succession_round_ballots
BEGIN
  SELECT RAISE(ABORT, 'round ballots are immutable');
END;

CREATE TRIGGER succession_round_ballots_no_delete
BEFORE DELETE ON succession_round_ballots
BEGIN
  SELECT RAISE(ABORT, 'round ballots are immutable');
END;

CREATE TRIGGER ceo_offers_terminal_immutable
BEFORE UPDATE ON ceo_offers
WHEN OLD.status <> 'pending'
BEGIN
  SELECT RAISE(ABORT, 'terminal CEO offers are immutable');
END;

CREATE TRIGGER ceo_changes_no_update
BEFORE UPDATE ON ceo_changes
BEGIN
  SELECT RAISE(ABORT, 'ceo_changes are append-only');
END;

CREATE TRIGGER ceo_changes_no_delete
BEFORE DELETE ON ceo_changes
BEGIN
  SELECT RAISE(ABORT, 'ceo_changes are append-only');
END;

CREATE TRIGGER succession_no_open_round_while_offer
BEFORE INSERT ON succession_rounds
WHEN NEW.closed_at IS NULL
BEGIN
  SELECT RAISE(ABORT, 'voting and a pending CEO offer cannot coexist')
  WHERE EXISTS (
    SELECT 1 FROM ceo_offers
    WHERE guild_id = NEW.guild_id AND company_id = NEW.company_id AND status = 'pending'
  );
END;

CREATE TRIGGER ceo_offer_no_open_round
BEFORE INSERT ON ceo_offers
WHEN NEW.status = 'pending'
BEGIN
  SELECT RAISE(ABORT, 'voting and a pending CEO offer cannot coexist')
  WHERE EXISTS (
    SELECT 1 FROM succession_rounds
    WHERE guild_id = NEW.guild_id AND company_id = NEW.company_id AND closed_at IS NULL
  );
END;

CREATE TRIGGER succession_ballots_no_pending_offer
BEFORE INSERT ON succession_ballots
BEGIN
  SELECT RAISE(ABORT, 'voting and a pending CEO offer cannot coexist')
  WHERE EXISTS (
    SELECT 1 FROM succession_processes process
    JOIN ceo_offers offer ON offer.guild_id = process.guild_id AND offer.company_id = process.company_id
    WHERE process.guild_id = NEW.guild_id AND process.id = NEW.process_id AND offer.status = 'pending'
  );
END;

CREATE TRIGGER share_holdings_cap_ballots_update
AFTER UPDATE OF shares ON share_holdings
WHEN NEW.holder_type = 'user' AND NEW.shares = 0
BEGIN
  DELETE FROM succession_ballots
  WHERE guild_id = NEW.guild_id
    AND voter_user_id = NEW.holder_user_id
    AND process_id IN (
      SELECT id FROM succession_processes
      WHERE guild_id = NEW.guild_id AND company_id = NEW.company_id AND status = 'active'
    );
END;

CREATE TRIGGER share_holdings_cap_ballots_lower
AFTER UPDATE OF shares ON share_holdings
WHEN NEW.holder_type = 'user' AND NEW.shares > 0
BEGIN
  UPDATE succession_ballots
  SET weight = NEW.shares
  WHERE guild_id = NEW.guild_id
    AND voter_user_id = NEW.holder_user_id
    AND weight > NEW.shares
    AND process_id IN (
      SELECT id FROM succession_processes
      WHERE guild_id = NEW.guild_id AND company_id = NEW.company_id AND status = 'active'
    );
END;

CREATE TRIGGER share_holdings_cap_ballots_delete
AFTER DELETE ON share_holdings
WHEN OLD.holder_type = 'user'
BEGIN
  DELETE FROM succession_ballots
  WHERE guild_id = OLD.guild_id
    AND voter_user_id = OLD.holder_user_id
    AND process_id IN (
      SELECT id FROM succession_processes
      WHERE guild_id = OLD.guild_id AND company_id = OLD.company_id AND status = 'active'
    );
END;
