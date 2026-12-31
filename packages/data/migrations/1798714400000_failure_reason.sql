-- Up Migration
-- Optional internal diagnostic for the final, committed provider failure.
ALTER TABLE jobs ADD COLUMN failure_reason text;
