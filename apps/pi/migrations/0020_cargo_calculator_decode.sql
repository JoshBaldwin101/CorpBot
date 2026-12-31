ALTER TABLE cargo_evidence ADD COLUMN decoded_ok INTEGER CHECK (decoded_ok IS NULL OR decoded_ok IN (0, 1));
