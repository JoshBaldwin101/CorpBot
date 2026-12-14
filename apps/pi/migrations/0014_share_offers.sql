CREATE TABLE share_offers (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  seller_user_id TEXT NOT NULL,
  recipient_user_id TEXT NOT NULL,
  shares INTEGER NOT NULL CHECK (shares > 0),
  price INTEGER NOT NULL CHECK (price >= 0),
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'declined', 'rescinded', 'expired', 'invalidated')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  resolved_at TEXT,
  ledger_transaction_id TEXT,
  notification_id TEXT,
  request_id TEXT,
  PRIMARY KEY (guild_id, id),
  FOREIGN KEY (guild_id, company_id) REFERENCES companies (guild_id, id),
  FOREIGN KEY (guild_id, seller_user_id) REFERENCES universe_members (guild_id, user_id),
  FOREIGN KEY (guild_id, recipient_user_id) REFERENCES universe_members (guild_id, user_id),
  CHECK (seller_user_id <> recipient_user_id)
);

CREATE INDEX share_offers_recipient ON share_offers (guild_id, recipient_user_id, status);
CREATE INDEX share_offers_seller ON share_offers (guild_id, seller_user_id, status);
CREATE UNIQUE INDEX share_offers_request ON share_offers (guild_id, seller_user_id, request_id) WHERE request_id IS NOT NULL;
