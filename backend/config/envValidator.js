const logger = require("../utils/logger");

const REQUIRED_ENV_VARS = [
  { key: "DATABASE_URL", description: "PostgreSQL Database URL (Neon / Postgres)" },
  { key: "SOROBAN_RPC_URL", description: "Soroban RPC Endpoint URL" },
];

const MIN_JWT_SECRET_LENGTH = 32;
const REDIS_URL_PROTOCOL_RE = /^rediss?:\/\//;
const CONTRACT_ID_REGEX = /^C[A-Z2-7]{55}$/;

/**
 * Optional env vars used by specific features.
 * COMMUNITY_WEBHOOK_URL: Discord/Telegram webhook for high-wager match broadcasts (issue #533).
 * When set, matches with wager_amount >= 100 XLM will trigger a rich embed notification.
 */
// COMMUNITY_WEBHOOK_URL is intentionally optional; absence simply disables the broadcast.

/**
 * Validates backend environment variables.
 * Logs a formatted error and exits process with code 1 if critical keys are missing.
 *
 * @param {Object} [options]
 * @param {boolean} [options.skipExit=false] - If true, throws Error instead of process.exit(1) (useful for testing)
 */
function validateEnv(options = {}) {
  const missingKeys = [];
  const invalidKeys = [];
  const isProduction = process.env.NODE_ENV === "production";

  for (const envVar of REQUIRED_ENV_VARS) {
    let value = process.env[envVar.key];
    if (!value && envVar.key === "SOROBAN_RPC_URL") value = process.env.STELLAR_RPC_URL;
    if (!value || String(value).trim() === "") {
      missingKeys.push(envVar);
    }
  }

  if (isProduction) {
    const jwtSecret = String(process.env.JWT_SECRET || "").trim();
    if (!jwtSecret) {
      missingKeys.push({
        key: "JWT_SECRET",
        description: `JWT signing secret (required in production, minimum ${MIN_JWT_SECRET_LENGTH} characters)`,
      });
    } else if (jwtSecret.length < MIN_JWT_SECRET_LENGTH) {
      invalidKeys.push({
        key: "JWT_SECRET",
        reason: `Must be at least ${MIN_JWT_SECRET_LENGTH} characters in production`,
      });
    }
  }

  if (process.env.REDIS_URL && !REDIS_URL_PROTOCOL_RE.test(process.env.REDIS_URL)) {
    invalidKeys.push({
      key: "REDIS_URL",
      reason: "Must start with redis:// or rediss://",
    });
  }

  if (process.env.ESCROW_CONTRACT_ADDRESS && !CONTRACT_ID_REGEX.test(process.env.ESCROW_CONTRACT_ADDRESS)) {
    invalidKeys.push({
      key: "ESCROW_CONTRACT_ADDRESS",
      reason: "Must be a 56-character Soroban C-address",
    });
  }

  if (missingKeys.length > 0 || invalidKeys.length > 0) {
    const sections = [];
    if (missingKeys.length > 0) {
      sections.push(
        `Missing required environment variable(s):\n${missingKeys
          .map((k) => `  - ${k.key} (${k.description})`)
          .join("\n")}`
      );
    }
    if (invalidKeys.length > 0) {
      sections.push(
        `Invalid environment variable(s):\n${invalidKeys
          .map((k) => `  - ${k.key} (${k.reason})`)
          .join("\n")}`
      );
    }
    const errorMessage = `CRITICAL CONFIGURATION ERROR:\n${sections.join(
      "\n"
    )}\nPlease check your .env configuration file before starting the server.`;

    if (logger && typeof logger.error === "function") {
      logger.error(errorMessage);
    } else {
      console.error(errorMessage);
    }

    if (options.skipExit || process.env.NODE_ENV === "test") {
      const failedKeys = [...missingKeys, ...invalidKeys].map((k) => k.key);
      throw new Error(`Environment Validation Failed: ${failedKeys.join(", ")}`);
    }

    process.exit(1);
  }

  return true;
}

module.exports = {
  validateEnv,
  REQUIRED_ENV_VARS,
};
