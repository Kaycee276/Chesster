-- Run this SQL in your Supabase SQL Editor

-- Games table
CREATE TABLE games (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  game_code VARCHAR(10) UNIQUE NOT NULL,
  game_type VARCHAR(50) DEFAULT 'chess',
  board_state JSONB NOT NULL,
  current_turn VARCHAR(10) NOT NULL,
  status VARCHAR(20) DEFAULT 'waiting',
  player_white BOOLEAN DEFAULT false,
  player_black BOOLEAN DEFAULT false,
  move_count INTEGER DEFAULT 0,
  winner VARCHAR(10),
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Moves table
CREATE TABLE moves (
  id UUID NOT NULL DEFAULT gen_random_uuid(),
  game_id UUID REFERENCES games(id) ON DELETE CASCADE,
  move_number INTEGER NOT NULL,
  player VARCHAR(10) NOT NULL,
  from_position JSONB NOT NULL,
  to_position JSONB NOT NULL,
  piece VARCHAR(5) NOT NULL,
  board_state_after JSONB NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

-- Bootstrap current and upcoming UTC months. Migration 031 covers existing data.
DO $$
DECLARE
  month_start timestamptz;
  month_end timestamptz;
BEGIN
  FOR n IN 0..2 LOOP
    month_start := (date_trunc('month', now() AT TIME ZONE 'UTC') + n * interval '1 month') AT TIME ZONE 'UTC';
    month_end := ((month_start AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC';
    EXECUTE format('CREATE TABLE IF NOT EXISTS public.%I PARTITION OF public.moves FOR VALUES FROM (%L) TO (%L)',
      'moves_' || to_char(month_start AT TIME ZONE 'UTC', 'YYYY_MM'), month_start, month_end);
  END LOOP;
END $$;
CREATE TABLE IF NOT EXISTS moves_default PARTITION OF moves DEFAULT;
ALTER TABLE moves_default ENABLE ROW LEVEL SECURITY;

-- Migration: add turn timer support
ALTER TABLE games ADD COLUMN turn_started_at TIMESTAMP WITH TIME ZONE;

-- Migration: add player wallet addresses
ALTER TABLE games ADD COLUMN player_white_address VARCHAR(255);
ALTER TABLE games ADD COLUMN player_black_address VARCHAR(255);

-- Migration: add wager/escrow support
ALTER TABLE games ADD COLUMN wager_amount NUMERIC;
ALTER TABLE games ADD COLUMN token_address VARCHAR(255);
ALTER TABLE games ADD COLUMN escrow_status JSONB;

-- Migration: add game state tracking columns
ALTER TABLE games ADD COLUMN in_check BOOLEAN DEFAULT false;
ALTER TABLE games ADD COLUMN last_move JSONB;
ALTER TABLE games ADD COLUMN draw_offer VARCHAR(10);

-- Migration: add captured pieces tracking
ALTER TABLE games ADD COLUMN captured_white JSONB DEFAULT '[]';
ALTER TABLE games ADD COLUMN captured_black JSONB DEFAULT '[]';

-- Migration: add move detail columns
ALTER TABLE moves ADD COLUMN is_check BOOLEAN DEFAULT false;
ALTER TABLE moves ADD COLUMN is_checkmate BOOLEAN DEFAULT false;
ALTER TABLE moves ADD COLUMN promotion VARCHAR(5);

-- Indexes for performance
CREATE INDEX idx_games_code ON games(game_code);
CREATE INDEX idx_moves_game ON moves(game_id, move_number);

-- Enable Row Level Security (optional but recommended)
ALTER TABLE games ENABLE ROW LEVEL SECURITY;
ALTER TABLE moves ENABLE ROW LEVEL SECURITY;

-- Policies (allow all for now, customize based on your auth needs)
CREATE POLICY "Allow all operations on games" ON games FOR ALL USING (true);
CREATE POLICY "Allow all operations on moves" ON moves FOR ALL USING (true);


  ALTER TABLE games
    ADD COLUMN IF NOT EXISTS escrow_create_tx  TEXT,
    ADD COLUMN IF NOT EXISTS escrow_join_tx    TEXT,
    ADD COLUMN IF NOT EXISTS escrow_resolve_tx TEXT;


-- Migration: add game duration time control
ALTER TABLE games
  ADD COLUMN IF NOT EXISTS time_control_seconds INTEGER DEFAULT 600;

-- Drop per-player clock columns (replaced by shared game timer)
ALTER TABLE games
  DROP COLUMN IF EXISTS white_time_left,
  DROP COLUMN IF EXISTS black_time_left;

-- Migration: add live chat messages
CREATE TABLE IF NOT EXISTS chat_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  game_code VARCHAR(10) NOT NULL,
  player_color VARCHAR(10) NOT NULL CHECK (player_color IN ('white', 'black')),
  message TEXT NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_chat_game_code ON chat_messages(game_code, created_at);
ALTER TABLE chat_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Allow all operations on chat_messages" ON chat_messages FOR ALL USING (true);

ALTER TABLE games ADD COLUMN IF NOT EXISTS game_started_at TIMESTAMP WITH TIME ZONE;

-- Migration: clock increment / time control support (feat #45)
-- Per-player remaining time is tracked in-memory by timerService while a
-- game is active (same non-persistent pattern the previous shared timer
-- used); these columns record the configured time control so a game's
-- clock can be reconstructed (preset + increment) after a join or restart.
ALTER TABLE games ADD COLUMN IF NOT EXISTS time_control_preset VARCHAR(20);
ALTER TABLE games ADD COLUMN IF NOT EXISTS time_increment_seconds INTEGER DEFAULT 0;

-- Migration: reconnect / disconnect end reason (feat #43)
-- end_reason already exists as free-form text (checkmate/stalemate/
-- resignation/draw_agreed/time); "disconnect" is a new valid value written
-- by gameModel.forfeitByDisconnect(), no schema change needed there.

-- Migration: user profiles for JWT-authenticated profile customization (feat #56)
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_address VARCHAR(255) UNIQUE NOT NULL,
  username VARCHAR(50),
  avatar_url TEXT,
  bio VARCHAR(280),
  country VARCHAR(56),
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_users_wallet_address ON users(wallet_address);
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Allow all operations on users" ON users FOR ALL USING (true);

-- Migration: undo/takeback request support (feat #54)
ALTER TABLE games ADD COLUMN IF NOT EXISTS undo_request VARCHAR(10);
ALTER TABLE games ADD COLUMN IF NOT EXISTS undo_request_at TIMESTAMP WITH TIME ZONE;

-- Migration 037: player achievement definitions and unlocks
CREATE TABLE IF NOT EXISTS achievement_definitions (
  key VARCHAR(64) PRIMARY KEY,
  title VARCHAR(120) NOT NULL,
  description TEXT NOT NULL,
  category VARCHAR(32) NOT NULL,
  tier VARCHAR(20) NOT NULL,
  xp_reward INTEGER NOT NULL DEFAULT 0 CHECK (xp_reward >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS player_achievements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_address VARCHAR(255) NOT NULL,
  achievement_key VARCHAR(64) NOT NULL REFERENCES achievement_definitions(key) ON DELETE RESTRICT,
  source_game_id UUID REFERENCES games(id) ON DELETE SET NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  unlocked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (wallet_address, achievement_key)
);

CREATE INDEX IF NOT EXISTS idx_player_achievements_wallet_unlocked
  ON player_achievements (wallet_address, unlocked_at DESC);

CREATE INDEX IF NOT EXISTS idx_player_achievements_achievement_key
  ON player_achievements (achievement_key);

CREATE INDEX IF NOT EXISTS idx_player_achievements_source_game
  ON player_achievements (source_game_id)
  WHERE source_game_id IS NOT NULL;

-- Migration 036: hot operational partial indexes
-- Guarded so this base schema remains runnable before later migrations add the
-- referenced tables and columns; re-running it after migrations is idempotent.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'games'
      AND column_name = 'deleted_at'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_games_open_lobbies
      ON games (created_at DESC)
      WHERE status = 'waiting' AND deleted_at IS NULL;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'games'
      AND column_name = 'escrow_refund_status'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_games_pending_escrow_refund
      ON games (updated_at ASC)
      WHERE escrow_refund_status IN ('none', 'failed') AND wager_amount > 0;
  END IF;

  IF to_regclass('public.player_flags') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_player_flags_pending_review
      ON player_flags (anomaly_score DESC, created_at ASC)
      WHERE status = 'pending';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'webhook_dead_letter_queue'
      AND column_name = 'next_retry_at'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_webhook_dlq_pending_retry
      ON webhook_dead_letter_queue (next_retry_at ASC)
      WHERE status = 'pending';
  END IF;
END $$;
