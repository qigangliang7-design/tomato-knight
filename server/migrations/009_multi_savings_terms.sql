DROP INDEX IF EXISTS one_open_term;
ALTER TABLE savings_requests ADD COLUMN IF NOT EXISTS principal bigint CHECK (principal IS NULL OR principal IN (1800, 3600, 5400));
