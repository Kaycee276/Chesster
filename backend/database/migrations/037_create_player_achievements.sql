-- 037_create_player_achievements.sql
-- Relational schema and baseline catalog for player achievements.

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

INSERT INTO achievement_definitions (key, title, description, category, tier, xp_reward, is_active)
VALUES
  ('FIRST_BLOOD', 'First Blood', 'Win your first rated match.', 'combat', 'bronze', 50, TRUE),
  ('SMOTHERED_MATE', 'Knight''s Whisper', 'Deliver checkmate with a Knight.', 'combat', 'gold', 250, TRUE),
  ('GIANT_SLAYER', 'Giant Slayer', 'Defeat an opponent rated 200+ Elo points higher.', 'combat', 'gold', 300, TRUE),
  ('SPEED_DEMON', 'Speed Demon', 'Win a Bullet game with more than 30 seconds remaining.', 'combat', 'silver', 150, TRUE),
  ('CENTURION', 'Centurion', 'Complete 100 rated games.', 'combat', 'platinum', 500, TRUE),
  ('UNDEFEATED_STREAK', 'Unstoppable', 'Reach a 5-game rated win streak.', 'combat', 'silver', 175, TRUE),
  ('TACTICIAN_STREAK', 'Tactician Streak', 'Reach a 7-day daily puzzle solve streak.', 'tactics', 'silver', 200, TRUE),
  ('PUZZLE_MASTER', 'Grand Tactician', 'Solve 50 tactical puzzles.', 'tactics', 'gold', 300, TRUE),
  ('ENDGAME_SURGEON', 'Endgame Surgeon', 'Win a game lasting 60 or more moves.', 'tactics', 'silver', 125, TRUE),
  ('HIGH_ROLLER', 'High Roller', 'Win a wagered escrow match of 100 XLM or more.', 'wager', 'gold', 350, TRUE),
  ('TOURNAMENT_VICTOR', 'Tournament Champion', 'Win first place in an official tournament.', 'tournament', 'platinum', 600, TRUE),
  ('SOCIAL_AMBASSADOR', 'Community Ambassador', 'Refer at least 3 active players to Chesster.', 'social', 'bronze', 100, TRUE)
ON CONFLICT (key) DO NOTHING;

-- DOWN
DROP TABLE IF EXISTS player_achievements;
DROP TABLE IF EXISTS achievement_definitions;
