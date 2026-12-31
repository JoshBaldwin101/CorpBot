CREATE TRIGGER cargo_rulesets_no_update
BEFORE UPDATE ON cargo_rulesets
BEGIN
  SELECT RAISE(ABORT, 'cargo_rulesets are immutable');
END;

CREATE TRIGGER cargo_rulesets_no_delete
BEFORE DELETE ON cargo_rulesets
BEGIN
  SELECT RAISE(ABORT, 'cargo_rulesets are immutable');
END;
