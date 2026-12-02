ALTER TABLE families ADD COLUMN IF NOT EXISTS savings_enabled boolean NOT NULL DEFAULT true;
ALTER TABLE families ADD COLUMN IF NOT EXISTS savings_reward_label text NOT NULL DEFAULT '游戏时间' CHECK (char_length(savings_reward_label) >= 1 AND char_length(savings_reward_label) <= 12);
ALTER TABLE families ADD COLUMN IF NOT EXISTS savings_exchange_ratio integer NOT NULL DEFAULT 6 CHECK (savings_exchange_ratio >= 2 AND savings_exchange_ratio <= 12);
ALTER TABLE families ADD COLUMN IF NOT EXISTS savings_term_enabled boolean NOT NULL DEFAULT true;
ALTER TABLE families ADD COLUMN IF NOT EXISTS savings_term_days integer NOT NULL DEFAULT 30 CHECK (savings_term_days >= 1 AND savings_term_days <= 90);
ALTER TABLE families ADD COLUMN IF NOT EXISTS savings_auto_credit boolean NOT NULL DEFAULT false;

ALTER TABLE focus_sessions ADD COLUMN IF NOT EXISTS savings_eligible boolean NOT NULL DEFAULT true;

ALTER TABLE savings_requests DROP CONSTRAINT IF EXISTS savings_requests_principal_check;
ALTER TABLE savings_requests ADD CONSTRAINT savings_requests_principal_check CHECK (principal IS NULL OR (principal >= 60 AND principal <= 86400));
ALTER TABLE savings_requests ADD COLUMN IF NOT EXISTS reward_minutes integer;
UPDATE savings_requests SET reward_minutes = GREATEST(1, ROUND(COALESCE(principal, 1800) / 360.0))::int WHERE kind = 'redeem' AND reward_minutes IS NULL;
