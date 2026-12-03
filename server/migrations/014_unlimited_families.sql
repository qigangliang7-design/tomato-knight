ALTER TABLE trial_settings DROP CONSTRAINT IF EXISTS trial_settings_max_families_check;
ALTER TABLE trial_settings ALTER COLUMN max_families DROP NOT NULL;
ALTER TABLE trial_settings ALTER COLUMN max_families DROP DEFAULT;
ALTER TABLE trial_settings ADD CONSTRAINT trial_settings_max_families_check CHECK(max_families IS NULL OR max_families >= 1);
UPDATE trial_settings SET max_families = NULL WHERE id = 1;
