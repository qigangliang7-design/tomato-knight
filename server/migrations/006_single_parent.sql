ALTER TABLE parents ADD COLUMN disabled_at timestamptz;
UPDATE parents SET disabled_at=now() WHERE family_role='member';
UPDATE sessions SET revoked=true WHERE parent_id IN (SELECT id FROM parents WHERE family_role='member');
UPDATE parents SET display_name='家长' WHERE family_role='owner';
ALTER TABLE parents ALTER COLUMN display_name SET DEFAULT '家长';
ALTER TABLE parents ADD CONSTRAINT parents_single_active_role CHECK(family_role='owner' OR disabled_at IS NOT NULL);
CREATE UNIQUE INDEX one_enabled_parent_per_family ON parents(family_id) WHERE disabled_at IS NULL;
