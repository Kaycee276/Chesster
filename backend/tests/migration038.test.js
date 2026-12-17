const fs = require("fs");
const path = require("path");
const {
  checkMigrationOrder,
  hasExecutableSql,
} = require("../scripts/check-migration-order");

const MIGRATION_PATH = path.resolve(
  __dirname,
  "../database/migrations/038_create_chess_studies.sql"
);
const SCHEMA_SQL_PATH = path.resolve(__dirname, "../database/schema.sql");
const PRISMA_SCHEMA_PATH = path.resolve(__dirname, "../prisma/schema.prisma");

function extractPrismaModel(schema, modelName) {
  const match = schema.match(new RegExp(`model ${modelName} \\{[\\s\\S]*?\\n\\}`));
  return match ? match[0] : "";
}

function expectSqlSchemaDefinitions(sql) {
  expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS (?:public\.)?chess_studies/i);
  expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS (?:public\.)?study_chapters/i);

  expect(sql).toMatch(
    /CHECK\s*\(\s*visibility IN \(\s*'private'\s*,\s*'unlisted'\s*,\s*'public'\s*\)\s*\)/i
  );
  expect(sql).toMatch(
    /REFERENCES (?:public\.)?chess_studies\s*\(\s*id\s*\)\s*ON DELETE CASCADE/i
  );
  expect(sql).toMatch(/UNIQUE\s*\(\s*study_id\s*,\s*position\s*\)/i);
  expect(sql).toMatch(/idx_chess_studies_search_gin[\s\S]*?USING GIN/i);
  expect(sql).toMatch(/to_tsvector\(\s*'english'\s*,/i);
  expect(sql).toMatch(/coalesce\(\s*title\s*,\s*''\s*\)/i);
  expect(sql).toMatch(/coalesce\(\s*description\s*,\s*''\s*\)/i);
  expect(sql).toMatch(/idx_chess_studies_tags_gin[\s\S]*?USING GIN\s*\(\s*tags\s*\)/i);

  expect(sql).toMatch(
    /ALTER TABLE (?:public\.)?chess_studies ENABLE ROW LEVEL SECURITY/i
  );
  expect(sql).toMatch(
    /ALTER TABLE (?:public\.)?study_chapters ENABLE ROW LEVEL SECURITY/i
  );
  expect(sql).toMatch(
    /CREATE POLICY chess_studies_select_policy[\s\S]*?visibility IN \(\s*'public'\s*,\s*'unlisted'\s*\)/i
  );
  expect(sql).toMatch(
    /CREATE POLICY chess_studies_select_policy[\s\S]*?owner_wallet[\s\S]*?service_role/i
  );
  expect(sql).toMatch(/CREATE POLICY study_chapters_select_policy/i);
  expect(sql).toMatch(/CREATE POLICY study_chapters_write_policy/i);
}

describe("migration 038: chess studies and study chapters schema", () => {
  const migrationSql = fs.readFileSync(MIGRATION_PATH, "utf8");
  const schemaSql = fs.readFileSync(SCHEMA_SQL_PATH, "utf8");
  const prismaSchema = fs.readFileSync(PRISMA_SCHEMA_PATH, "utf8");

  test("is a valid, executable migration with unique 038 prefix", () => {
    expect(hasExecutableSql(migrationSql)).toBe(true);
    const result = checkMigrationOrder(path.dirname(MIGRATION_PATH));
    expect(result.checkedCount).toBeGreaterThanOrEqual(38);
    expect(result.errors.filter((error) => error.includes("038"))).toEqual([]);
  });

  test("Prisma schema defines ChessStudy with required fields, indexes, and mapping", () => {
    const studyModel = extractPrismaModel(prismaSchema, "ChessStudy");
    expect(studyModel).not.toBe("");
    expect(studyModel).toMatch(/slug\s+String\s+@unique/);
    expect(studyModel).toMatch(/owner_wallet\s+String/);
    expect(studyModel).toMatch(/title\s+String\s+@db\.VarChar\(160\)/);
    expect(studyModel).toMatch(/description\s+String/);
    expect(studyModel).toMatch(/visibility\s+String/);
    expect(studyModel).toMatch(/tags\s+String\[\]/);
    expect(studyModel).toMatch(/chapter_count\s+Int/);
    expect(studyModel).toMatch(/views_count\s+Int/);
    expect(studyModel).toMatch(/created_at\s+DateTime/);
    expect(studyModel).toMatch(/updated_at\s+DateTime/);
    expect(studyModel).toMatch(/chapters\s+StudyChapter\[\]/);
    expect(studyModel).toContain('map: "idx_chess_studies_tags_gin"');
    expect(studyModel).toContain('@@map("chess_studies")');
  });

  test("Prisma schema defines StudyChapter with cascade relation and unique position", () => {
    const chapterModel = extractPrismaModel(prismaSchema, "StudyChapter");
    expect(chapterModel).not.toBe("");
    expect(chapterModel).toMatch(/study_id\s+String/);
    expect(chapterModel).toMatch(/position\s+Int/);
    expect(chapterModel).toMatch(/title\s+String/);
    expect(chapterModel).toMatch(/initial_fen\s+String/);
    expect(chapterModel).toMatch(/orientation\s+String/);
    expect(chapterModel).toMatch(/move_tree\s+Json/);
    expect(chapterModel).toMatch(/annotations\s+Json/);
    expect(chapterModel).toMatch(/pgn\s+String/);
    expect(chapterModel).toMatch(/created_at\s+DateTime/);
    expect(chapterModel).toMatch(/updated_at\s+DateTime/);
    expect(chapterModel).toMatch(
      /study\s+ChessStudy\s+@relation\([^)]*onDelete:\s*Cascade/
    );
    expect(chapterModel).toContain("@@unique([study_id, position])");
    expect(chapterModel).toContain('@@map("study_chapters")');
  });

  test("migration 038 defines tables, constraints, GIN indexes, and RLS policies", () => {
    expectSqlSchemaDefinitions(migrationSql);
    expect(migrationSql).toMatch(
      /--\s*DOWN[\s\S]*DROP TABLE IF EXISTS (?:public\.)?study_chapters[\s\S]*DROP TABLE IF EXISTS (?:public\.)?chess_studies/i
    );
  });

  test("base schema.sql mirrors the chess studies definitions", () => {
    expectSqlSchemaDefinitions(schemaSql);
  });
});
