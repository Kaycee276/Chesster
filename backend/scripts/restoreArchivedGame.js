#!/usr/bin/env node
const coldStorageService = require("../services/coldStorageService");
const db = require("../config/db");

function parseOptions(args) {
  const options = {};
  const positionals = [];

  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    if (flag === "--dry-run") {
      options.dryRun = true;
    } else if (flag === "--object-key" || flag === "--game-code") {
      const value = args[++index];
      if (!value || value.startsWith("--")) {
        throw new Error(`${flag} requires a value`);
      }
      options[flag === "--object-key" ? "objectKey" : "gameCode"] = value;
    } else if (flag === "--help" || flag === "-h") {
      options.help = true;
    } else if (flag.startsWith("-")) {
      throw new Error(`Unknown option: ${flag}`);
    } else {
      positionals.push(flag);
    }
  }

  if (!options.objectKey && positionals[0]) options.objectKey = positionals[0];
  if (!options.gameCode && positionals[1]) options.gameCode = positionals[1];

  if (!options.help && (!options.objectKey || !options.gameCode)) {
    throw new Error(
      "Usage: node backend/scripts/restoreArchivedGame.js --object-key <s3-key-or-uri> --game-code <code> [--dry-run]"
    );
  }

  return options;
}

async function main(args) {
  const options = parseOptions(args);
  if (options.help) {
    console.log(
      "Usage: node backend/scripts/restoreArchivedGame.js --object-key <s3-key-or-uri> --game-code <code> [--dry-run]"
    );
    return;
  }

  try {
    const result = await coldStorageService.restoreGameFromColdStorage(
      options.objectKey,
      options.gameCode,
      { dryRun: Boolean(options.dryRun) }
    );
    console.log(JSON.stringify(result));
  } finally {
    await db.getPool().end();
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error("Archived game restore failed:", error.message);
    process.exitCode = 1;
  });
}

module.exports = { parseOptions, main };
