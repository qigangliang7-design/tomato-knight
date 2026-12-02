ALTER TABLE families ADD COLUMN IF NOT EXISTS weekly_game_limit integer NOT NULL DEFAULT 30 CHECK (weekly_game_limit >= 0 AND weekly_game_limit <= 300);
