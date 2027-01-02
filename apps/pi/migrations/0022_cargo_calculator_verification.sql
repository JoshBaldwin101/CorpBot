CREATE TABLE cargo_calculator_verifications (
  guild_id TEXT NOT NULL,
  id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  evidence_id TEXT NOT NULL,
  source_hash TEXT NOT NULL,
  actor_user_id TEXT NOT NULL,
  readings_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, id),
  FOREIGN KEY (guild_id, run_id) REFERENCES cargo_runs (guild_id, id)
);

CREATE INDEX cargo_calculator_verifications_run ON cargo_calculator_verifications (guild_id, run_id, created_at);
