-- corpbot:foreign-keys=off
-- corpbot:raises-floor=1
-- corpbot:rebuild=companies

CREATE TABLE companies_new (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  founder_user_id TEXT NOT NULL,
  ceo_user_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'dissolved')),
  listing_status TEXT NOT NULL DEFAULT 'private' CHECK (listing_status IN ('private', 'public')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, id),
  UNIQUE (guild_id, normalized_name),
  FOREIGN KEY (guild_id, founder_user_id) REFERENCES universe_members (guild_id, user_id),
  FOREIGN KEY (guild_id, ceo_user_id) REFERENCES universe_members (guild_id, user_id)
);

INSERT INTO companies_new (
  guild_id, id, name, normalized_name, founder_user_id, ceo_user_id, status, listing_status, created_at
)
SELECT
  guild_id, id, name, normalized_name, founder_user_id, ceo_user_id, status, listing_status, created_at
FROM companies;

DROP TABLE companies;
ALTER TABLE companies_new RENAME TO companies;
