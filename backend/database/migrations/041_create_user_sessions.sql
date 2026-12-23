-- Migration: 041_create_user_sessions.sql
-- Description: Durable refresh-token family sessions with revocation columns
-- (Issue #903). Only the SHA-256 hash of a token is stored.

-- UP
CREATE TABLE IF NOT EXISTS user_sessions (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE ON UPDATE CASCADE,
  family_id      UUID NOT NULL,
  token_hash     TEXT NOT NULL,
  expires_at     TIMESTAMPTZ(6) NOT NULL,
  revoked_at     TIMESTAMPTZ(6),
  revoked_reason VARCHAR(64),
  created_at     TIMESTAMPTZ(6) NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS user_sessions_token_hash_key
  ON user_sessions (token_hash);

CREATE INDEX IF NOT EXISTS idx_user_sessions_family_id
  ON user_sessions (family_id);

CREATE INDEX IF NOT EXISTS idx_user_sessions_user_revoked
  ON user_sessions (user_id, revoked_at);

-- Written only by the backend service role; never exposed to clients.
ALTER TABLE user_sessions ENABLE ROW LEVEL SECURITY;

-- DOWN
DROP TABLE IF EXISTS user_sessions;
