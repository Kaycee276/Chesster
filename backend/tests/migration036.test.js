const fs = require("node:fs");
const path = require("node:path");

const migration = fs.readFileSync(
  path.join(__dirname, "../database/migrations/036_add_hot_partial_indexes.sql"),
  "utf8"
);
const schema = fs.readFileSync(path.join(__dirname, "../database/schema.sql"), "utf8");
const gameModel = fs.readFileSync(path.join(__dirname, "../models/gameModel.js"), "utf8");
const cronService = fs.readFileSync(path.join(__dirname, "../services/cronService.js"), "utf8");
const webhookService = fs.readFileSync(path.join(__dirname, "../services/webhookService.js"), "utf8");

describe("Migration 036 hot operational partial indexes", () => {
  it("defines all four partial indexes with the expected columns and predicates", () => {
    expect(migration).toMatch(
      /CREATE INDEX IF NOT EXISTS idx_games_open_lobbies\s+ON games \(created_at DESC\)\s+WHERE status = 'waiting' AND deleted_at IS NULL;/
    );
    expect(migration).toMatch(
      /CREATE INDEX IF NOT EXISTS idx_games_pending_escrow_refund\s+ON games \(updated_at ASC\)\s+WHERE escrow_refund_status IN \('none', 'failed'\) AND wager_amount > 0;/
    );
    expect(migration).toMatch(
      /CREATE INDEX IF NOT EXISTS idx_player_flags_pending_review\s+ON player_flags \(anomaly_score DESC, created_at ASC\)\s+WHERE status = 'pending';/
    );
    expect(migration).toMatch(
      /CREATE INDEX IF NOT EXISTS idx_webhook_dlq_pending_retry\s+ON webhook_dead_letter_queue \(next_retry_at ASC\)\s+WHERE status = 'pending';/
    );
  });

  it("is idempotent and provides rollback statements", () => {
    expect(migration.match(/CREATE INDEX IF NOT EXISTS/g)).toHaveLength(4);
    expect(migration.match(/DROP INDEX IF EXISTS/g)).toHaveLength(4);
  });

  it("mirrors the index definitions in the base schema", () => {
    for (const indexName of [
      "idx_games_open_lobbies",
      "idx_games_pending_escrow_refund",
      "idx_player_flags_pending_review",
      "idx_webhook_dlq_pending_retry",
    ]) {
      expect(schema).toContain(indexName);
    }
    expect(schema).toMatch(
      /idx_games_open_lobbies[\s\S]*ON games \(created_at DESC\)[\s\S]*WHERE status = 'waiting' AND deleted_at IS NULL;/
    );
    expect(schema).toMatch(
      /idx_player_flags_pending_review[\s\S]*ON player_flags \(anomaly_score DESC, created_at ASC\)[\s\S]*WHERE status = 'pending';/
    );
  });

  it("matches the operational query filters in the backend", () => {
    expect(gameModel).toMatch(/\.eq\("status", "waiting"\)/);
    expect(gameModel).toMatch(/\.order\("created_at", \{ ascending: false \}\)/);
    expect(gameModel).toMatch(/\.is\("deleted_at", null\)/);
    expect(gameModel).toContain('"none", "failed", "pending"');
    expect(gameModel).toMatch(/select\("id, game_code, wager_amount, escrow_status, escrow_refund_status"\)/);

    expect(cronService).toMatch(/from\("player_flags"\)[\s\S]*?\.eq\("status", "pending"\)/);
    expect(webhookService).toMatch(/\.eq\("status", DLQ_STATUS\.PENDING\)[\s\S]*?\.lte\("next_retry_at"/);
  });
});
