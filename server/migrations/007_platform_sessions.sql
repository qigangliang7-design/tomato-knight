CREATE TABLE platform_sessions(id uuid PRIMARY KEY, admin_id uuid NOT NULL REFERENCES platform_admins(id), token_hash text UNIQUE NOT NULL, expires_at timestamptz NOT NULL, revoked boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX platform_sessions_admin ON platform_sessions(admin_id);
