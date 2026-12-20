const helmet = require("helmet");

/**
 * Strict Content-Security-Policy (CSP) middleware for Chesster (Issue #325 & Issue #444).
 * Enforces origin isolation, blocks unauthorized framing, allows Stockfish WASM compilation
 * with 'wasm-unsafe-eval', and restricts connection endpoints to Stellar RPC/Horizon nodes.
 */
function createCspMiddleware() {
  const isProduction = process.env.NODE_ENV === "production";

  return helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: isProduction
          ? ["'self'", "'wasm-unsafe-eval'"]
          : ["'self'", "'wasm-unsafe-eval'", "'unsafe-inline'", "'unsafe-eval'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:", "blob:", "https:"],
        connectSrc: [
          "'self'",
          "wss:",
          "ws:",
          "https://horizon.stellar.org",
          "https://horizon-testnet.stellar.org",
          "https://soroban-testnet.stellar.org",
          "https://*.stellar.org",
          "https://*.supabase.co",
        ],
        fontSrc: ["'self'", "data:"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        upgradeInsecureRequests: isProduction ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
  });
}

const BODY_METHODS = new Set(["POST", "PUT", "PATCH"]);

/**
 * Rejects mutating requests that are not declared as JSON with 415 (Issue #911).
 * `text/plain` and form-encoded bodies can be sent cross-origin without a CORS
 * preflight, so refusing them closes that simple-request route. A mutating
 * request without a body is rejected too.
 */
function requireJsonContentType(req, res, next) {
  if (BODY_METHODS.has(req.method) && !req.is("application/json")) {
    return res.status(415).json({ success: false, error: "Content-Type must be application/json" });
  }
  return next();
}

module.exports = {
  createCspMiddleware,
  requireJsonContentType,
};
