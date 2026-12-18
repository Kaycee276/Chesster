-- Migration: 040_add_move_and_player_flag_time_indexes.sql
-- Description: Time-ordered composite indexes for move range scans (archival,
-- replay) and the moderation flag queue (Issue #901).
-- idx_moves_game_id_created_at is already created by migration 003 and carried
-- through the partitioning in 031; it is repeated so the schema does not depend
-- on that history. Building an index locks the table against writes.
-- Rollback leaves the moves index in place because migration 003 owns it.

-- UP
CREATE INDEX IF NOT EXISTS idx_moves_game_id_created_at
  ON moves (game_id, created_at);

CREATE INDEX IF NOT EXISTS idx_player_flags_status_created_at
  ON player_flags (status, created_at DESC);

-- DOWN
DROP INDEX IF EXISTS idx_player_flags_status_created_at;
