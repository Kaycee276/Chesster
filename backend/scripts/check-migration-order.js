#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");

const DEFAULT_MIGRATIONS_DIR = path.resolve(
  __dirname,
  "../database/migrations"
);

// Legacy duplicate prefixes and unnumbered files predating enforcement (< 036)
const LEGACY_DUPLICATE_PREFIXES = new Set([
  "017",
  "018",
  "020",
  "021",
  "024",
  "032",
  "035",
]);
const LEGACY_UNNUMBERED_FILES = new Set(["add_escrow_columns.sql"]);
const MIGRATION_FILENAME_RE = /^(\d{3})_[a-zA-Z0-9_]+\.sql$/;

/**
 * Strip SQL line/block comments and whitespace to verify non-empty SQL content.
 */
function hasExecutableSql(content) {
  const withoutBlockComments = content.replace(/\/\*[\s\S]*?\*\//g, "");
  const withoutLineComments = withoutBlockComments.replace(/--.*$/gm, "");
  return withoutLineComments.trim().length > 0;
}

/**
 * Validate migration filenames, sequence uniqueness (>= 036), and non-empty SQL bodies.
 * @param {string} migrationsDir
 * @returns {{ ok: boolean, errors: string[], checkedCount: number }}
 */
function checkMigrationOrder(migrationsDir = DEFAULT_MIGRATIONS_DIR) {
  const errors = [];

  if (!fs.existsSync(migrationsDir)) {
    return {
      ok: false,
      errors: [`Migrations directory does not exist: ${migrationsDir}`],
      checkedCount: 0,
    };
  }

  const files = fs
    .readdirSync(migrationsDir)
    .filter((file) => file.endsWith(".sql"))
    .sort();

  const seenPrefixes = new Map();

  for (const file of files) {
    const fullPath = path.join(migrationsDir, file);
    const content = fs.readFileSync(fullPath, "utf8");

    if (!hasExecutableSql(content)) {
      errors.push(`Migration file has empty SQL body: ${file}`);
    }

    if (LEGACY_UNNUMBERED_FILES.has(file)) {
      continue;
    }

    const match = file.match(MIGRATION_FILENAME_RE);
    if (!match) {
      errors.push(
        `Malformed migration filename "${file}": expected zero-padded 3-digit prefix (e.g. 036_description.sql)`
      );
      continue;
    }

    const prefix = match[1];
    const prefixNum = Number.parseInt(prefix, 10);

    if (!seenPrefixes.has(prefix)) {
      seenPrefixes.set(prefix, [file]);
    } else {
      seenPrefixes.get(prefix).push(file);
      if (prefixNum >= 36 || !LEGACY_DUPLICATE_PREFIXES.has(prefix)) {
        errors.push(
          `Duplicate migration prefix "${prefix}" found in: ${seenPrefixes
            .get(prefix)
            .join(", ")}`
        );
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    checkedCount: files.length,
  };
}

if (require.main === module) {
  const targetDir = process.argv[2]
    ? path.resolve(process.argv[2])
    : DEFAULT_MIGRATIONS_DIR;
  const result = checkMigrationOrder(targetDir);

  if (!result.ok) {
    console.error("Migration order check failed:");
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log(
    `Migration order check passed (${result.checkedCount} SQL files verified).`
  );
}

module.exports = {
  checkMigrationOrder,
  hasExecutableSql,
  LEGACY_DUPLICATE_PREFIXES,
  LEGACY_UNNUMBERED_FILES,
};
