ALTER TABLE parents DROP CONSTRAINT parents_id_check;
ALTER TABLE parents ADD CONSTRAINT parents_id_check CHECK (id IN (1,2));
ALTER TABLE parents ADD COLUMN display_name text NOT NULL DEFAULT '爸爸';
ALTER TABLE sessions ADD COLUMN parent_id integer REFERENCES parents(id);
UPDATE sessions SET parent_id=1 WHERE role='parent';
ALTER TABLE audit_logs ADD COLUMN actor_name text;
CREATE UNIQUE INDEX one_bonus_reversal ON ledger(source_id) WHERE kind='bonus_reversal';
