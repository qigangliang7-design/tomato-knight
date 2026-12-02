CREATE TABLE savings_wallet(id integer PRIMARY KEY CHECK(id=1), seconds bigint NOT NULL DEFAULT 0 CHECK(seconds>=0));
INSERT INTO savings_wallet(id) VALUES(1);
CREATE TABLE focus_reviews(focus_id uuid PRIMARY KEY REFERENCES focus_sessions, factor integer NOT NULL CHECK(factor IN (0,1,2)), seconds bigint NOT NULL, reviewer text NOT NULL, version integer NOT NULL DEFAULT 1, reviewed_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE savings_terms(id uuid PRIMARY KEY, principal bigint NOT NULL CHECK(principal>0), status text NOT NULL CHECK(status IN ('active','matured','closed')), started_at timestamptz NOT NULL, matures_at timestamptz NOT NULL, rounds integer NOT NULL DEFAULT 0, version integer NOT NULL DEFAULT 1);
CREATE UNIQUE INDEX one_open_term ON savings_terms((true)) WHERE status IN ('active','matured');
CREATE TABLE savings_requests(id uuid PRIMARY KEY, kind text NOT NULL CHECK(kind IN ('redeem','deposit','renew','withdraw')), term_id uuid REFERENCES savings_terms, term_version integer, status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')), created_at timestamptz NOT NULL DEFAULT now(), decided_at timestamptz, decided_by text);
CREATE UNIQUE INDEX one_pending_savings_request ON savings_requests((true)) WHERE status='pending';
CREATE TABLE savings_history(id uuid PRIMARY KEY, kind text NOT NULL, seconds bigint NOT NULL DEFAULT 0, description text NOT NULL, actor text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
