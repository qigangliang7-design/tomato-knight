CREATE TABLE password_resets (
  id uuid PRIMARY KEY,
  family_id integer NOT NULL,
  parent_id integer NOT NULL,
  token_hash text NOT NULL UNIQUE,
  created_by uuid NOT NULL REFERENCES platform_admins(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT (clock_timestamp()+interval '30 minutes'),
  used_at timestamptz,
  revoked_at timestamptz,
  FOREIGN KEY(family_id,parent_id) REFERENCES parents(family_id,id)
);
CREATE UNIQUE INDEX one_pending_password_reset ON password_resets(parent_id) WHERE used_at IS NULL AND revoked_at IS NULL;
