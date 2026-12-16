const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  checkMigrationOrder,
  hasExecutableSql,
} = require("../scripts/check-migration-order");

describe("check-migration-order", () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "chesster-migrations-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test("passes on the repository backend/database/migrations directory", () => {
    const repoMigrations = path.resolve(__dirname, "../database/migrations");
    const result = checkMigrationOrder(repoMigrations);
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.checkedCount).toBeGreaterThan(30);
  });

  test("passes on valid unique migration sequence >= 036", () => {
    fs.writeFileSync(
      path.join(tmpDir, "036_add_match_metrics.sql"),
      "CREATE TABLE IF NOT EXISTS match_metrics (id SERIAL PRIMARY KEY);"
    );
    fs.writeFileSync(
      path.join(tmpDir, "037_add_metrics_index.sql"),
      "CREATE INDEX IF NOT EXISTS idx_metrics ON match_metrics(id);"
    );

    const result = checkMigrationOrder(tmpDir);
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.checkedCount).toBe(2);
  });

  test("fails when duplicate prefix >= 036 is introduced", () => {
    fs.writeFileSync(
      path.join(tmpDir, "036_first.sql"),
      "CREATE TABLE first_t (id INT);"
    );
    fs.writeFileSync(
      path.join(tmpDir, "036_second.sql"),
      "CREATE TABLE second_t (id INT);"
    );

    const result = checkMigrationOrder(tmpDir);
    expect(result.ok).toBe(false);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatch(/Duplicate migration prefix "036"/);
  });

  test("fails on malformed filenames without 3-digit zero-padded prefix", () => {
    fs.writeFileSync(
      path.join(tmpDir, "36_short_prefix.sql"),
      "SELECT 1;"
    );
    fs.writeFileSync(
      path.join(tmpDir, "unnumbered_migration.sql"),
      "SELECT 1;"
    );

    const result = checkMigrationOrder(tmpDir);
    expect(result.ok).toBe(false);
    expect(result.errors).toHaveLength(2);
    expect(result.errors[0]).toMatch(/Malformed migration filename/);
    expect(result.errors[1]).toMatch(/Malformed migration filename/);
  });

  test("fails when migration SQL body is empty or comments-only", () => {
    fs.writeFileSync(
      path.join(tmpDir, "036_empty.sql"),
      "-- just a comment\n   /* another comment */\n"
    );

    const result = checkMigrationOrder(tmpDir);
    expect(result.ok).toBe(false);
    expect(result.errors[0]).toMatch(/empty SQL body/);
    expect(hasExecutableSql("-- comment only")).toBe(false);
  });
});
