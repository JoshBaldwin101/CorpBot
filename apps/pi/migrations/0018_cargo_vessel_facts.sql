ALTER TABLE cargo_runs ADD COLUMN assist_most_of_trip INTEGER NOT NULL DEFAULT 0 CHECK (assist_most_of_trip IN (0, 1));
ALTER TABLE cargo_runs ADD COLUMN assist_propulsion TEXT CHECK (assist_propulsion IS NULL OR assist_propulsion IN ('diesel', 'steam', 'sail'));
ALTER TABLE cargo_runs ADD COLUMN assist_auxiliary_engine INTEGER NOT NULL DEFAULT 0 CHECK (assist_auxiliary_engine IN (0, 1));
ALTER TABLE cargo_runs ADD COLUMN loss_reason TEXT;
