-- 036_add_hot_partial_indexes.sql
-- Partial indexes keep hot operational queues small and resident in memory.

-- Existing databases partitioned by an older 012 may be missing this column
-- from migration 005. Restore it before indexing so the migration is safe to
-- apply to both fresh and already-migrated databases.
ALTER TABLE games ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_games_open_lobbies
  ON games (created_at DESC)
  WHERE status = 'waiting' AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_games_pending_escrow_refund
  ON games (updated_at ASC)
  WHERE escrow_refund_status IN ('none', 'failed') AND wager_amount > 0;

CREATE INDEX IF NOT EXISTS idx_player_flags_pending_review
  ON player_flags (anomaly_score DESC, created_at ASC)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_webhook_dlq_pending_retry
  ON webhook_dead_letter_queue (next_retry_at ASC)
  WHERE status = 'pending';

-- DOWN
DROP INDEX IF EXISTS idx_webhook_dlq_pending_retry;
DROP INDEX IF EXISTS idx_player_flags_pending_review;
DROP INDEX IF EXISTS idx_games_pending_escrow_refund;
DROP INDEX IF EXISTS idx_games_open_lobbies;
