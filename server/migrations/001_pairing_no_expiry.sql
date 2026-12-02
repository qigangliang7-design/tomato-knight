ALTER TABLE pairing_codes ALTER COLUMN expires_at DROP NOT NULL;
UPDATE pairing_codes SET expires_at = NULL WHERE used = false;
