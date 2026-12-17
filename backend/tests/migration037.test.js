const fs = require("node:fs");
const path = require("node:path");
const { ACHIEVEMENT_CATALOG } = require("../services/achievementService");

const migration = fs.readFileSync(
  path.join(__dirname, "../database/migrations/037_create_player_achievements.sql"),
  "utf8"
);
const schema = fs.readFileSync(path.join(__dirname, "../database/schema.sql"), "utf8");
const prismaSchema = fs.readFileSync(path.join(__dirname, "../prisma/schema.prisma"), "utf8");

describe("Migration 037 player achievements schema", () => {
  it("defines the Prisma achievement models and relationships", () => {
    expect(prismaSchema).toMatch(/model AchievementDefinition \{[\s\S]*?key\s+String\s+@id/);
    expect(prismaSchema).toMatch(/xp_reward\s+Int/);
    expect(prismaSchema).toMatch(/is_active\s+Boolean/);
    expect(prismaSchema).toMatch(/model PlayerAchievement \{[\s\S]*?source_game_id\s+String\?\s+@db\.Uuid/);
    expect(prismaSchema).toMatch(/metadata\s+Json\s+@default\("\{\}"\)\s+@db\.JsonB/);
    expect(prismaSchema).toMatch(/@@unique\(\[wallet_address, achievement_key\]\)/);
    expect(prismaSchema).toMatch(
      /@@index\(\[wallet_address, unlocked_at\(sort: Desc\)\], map: "idx_player_achievements_wallet_unlocked"\)/
    );
    expect(prismaSchema).toMatch(/references: \[id\], onDelete: SetNull/);
    expect(prismaSchema).toMatch(/@@map\("achievement_definitions"\)/);
    expect(prismaSchema).toMatch(/@@map\("player_achievements"\)/);
  });

  it("creates both tables idempotently with the required uniqueness and foreign keys", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS achievement_definitions/);
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS player_achievements/);
    expect(migration).toMatch(/UNIQUE \(wallet_address, achievement_key\)/);
    expect(migration).toMatch(/source_game_id UUID REFERENCES games\(id\) ON DELETE SET NULL/);
    expect(migration).toMatch(
      /achievement_key VARCHAR\(64\) NOT NULL REFERENCES achievement_definitions\(key\) ON DELETE RESTRICT/
    );
    expect(migration).toMatch(
      /CREATE INDEX IF NOT EXISTS idx_player_achievements_wallet_unlocked\s+ON player_achievements \(wallet_address, unlocked_at DESC\)/
    );
  });

  it("seeds all baseline achievements idempotently", () => {
    expect(migration).toMatch(/INSERT INTO achievement_definitions/);
    expect(migration).toMatch(/ON CONFLICT \(key\) DO NOTHING/);
    for (const achievement of ACHIEVEMENT_CATALOG) {
      expect(migration).toContain(`'${achievement.key}'`);
      expect(migration).toContain(achievement.title.replace(/'/g, "''"));
      expect(migration).toContain(achievement.description.replace(/'/g, "''"));
    }
  });

  it("mirrors the achievement table definitions in the base schema", () => {
    expect(schema).toMatch(/CREATE TABLE IF NOT EXISTS achievement_definitions/);
    expect(schema).toMatch(/CREATE TABLE IF NOT EXISTS player_achievements/);
    expect(schema).toMatch(/UNIQUE \(wallet_address, achievement_key\)/);
    expect(schema).toMatch(/source_game_id UUID REFERENCES games\(id\) ON DELETE SET NULL/);
    expect(schema).toContain("idx_player_achievements_wallet_unlocked");
  });
});
