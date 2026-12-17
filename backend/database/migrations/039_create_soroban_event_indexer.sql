-- Migration: 039_create_soroban_event_indexer.sql
-- Description: Persistence for the Soroban RPC escrow event indexer (Issue #889).
-- `soroban_indexer_cursor` is the durable fallback for the Redis ledger cursor,
-- and `soroban_indexed_events` records every applied contract event id so a
-- re-delivered event (at-least-once polling) is never applied twice.

-- UP
CREATE TABLE IF NOT EXISTS soroban_indexer_cursor (
  id            VARCHAR(64) PRIMARY KEY,
  last_ledger   INTEGER NOT NULL DEFAULT 0,
  paging_token  TEXT,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS soroban_indexed_events (
  event_id     VARCHAR(128) PRIMARY KEY,
  event_type   VARCHAR(48) NOT NULL,
  match_id     VARCHAR(64),
  ledger       INTEGER NOT NULL,
  tx_hash      TEXT,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_soroban_indexed_events_match
  ON soroban_indexed_events (match_id);

-- Written only by the backend service role; never exposed to clients.
ALTER TABLE soroban_indexer_cursor ENABLE ROW LEVEL SECURITY;
ALTER TABLE soroban_indexed_events ENABLE ROW LEVEL SECURITY;

-- DOWN
DROP TABLE IF EXISTS soroban_indexed_events;
DROP TABLE IF EXISTS soroban_indexer_cursor;
