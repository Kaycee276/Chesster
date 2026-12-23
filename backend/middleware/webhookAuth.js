const express = require("express");
const { verifyIngressSignature } = require("../services/webhookService");
const logger = require("../utils/logger");

const SIGNATURE_HEADER = "x-chesster-signature";
const MAX_WEBHOOK_BODY = process.env.WEBHOOK_MAX_BODY || "256kb";
const DEFAULT_REPLAY_TOLERANCE_SECONDS = 300;
// Same `t=<unix seconds>,v1=<hex HMAC of "t.body">` format as outbound webhooks.
const TIMESTAMPED_SIGNATURE = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/;

/**
 * Captures the request body as a raw Buffer. The HMAC must be computed over the
 * exact bytes the sender signed, so JSON must not be parsed (and re-serialized)
 * before verification.
 */
const captureRawBody = express.raw({ type: "application/json", limit: MAX_WEBHOOK_BODY });

function reject(res) {
  return res.status(401).json({ success: false, error: "Invalid webhook signature" });
}

function replayToleranceSeconds() {
  const configured = Number(process.env.WEBHOOK_REPLAY_TOLERANCE_SECONDS);
  return Number.isInteger(configured) && configured > 0 ? configured : DEFAULT_REPLAY_TOLERANCE_SECONDS;
}

/**
 * Resolves the bytes and digest a signature header commits to. Timestamped
 * signatures outside the replay window return null. The body-only `sha256=`
 * format carries no time and stays accepted for existing senders.
 */
function signedContent(rawBody, header) {
  const match = typeof header === "string" && TIMESTAMPED_SIGNATURE.exec(header);
  if (!match) return { content: rawBody, signature: header };

  const [, timestamp, digest] = match;
  const ageSeconds = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp));
  if (ageSeconds > replayToleranceSeconds()) return null;
  return {
    content: Buffer.concat([Buffer.from(`${timestamp}.`), rawBody]),
    signature: `sha256=${digest}`,
  };
}

/**
 * Verifies the x-chesster-signature header against the raw body and
 * WEBHOOK_SECRET, then exposes the parsed payload as req.body (Issue #581).
 * Supports dual-secret rotation (Issue #702) for zero-downtime key rotation:
 * attempts primary secret first, then secondary if configured.
 * Missing headers, missing secrets, altered payloads, expired timestamps and
 * bad signatures all return 401 with an identical response so callers learn nothing about why.
 */
function verifySignature(req, res, next) {
  const rawBody = req.body;
  if (!Buffer.isBuffer(rawBody)) {
    // No body, or a content type other than application/json.
    return reject(res);
  }

  const primarySecret = process.env.WEBHOOK_SECRET_PRIMARY || process.env.WEBHOOK_SECRET;
  const secondarySecret = process.env.WEBHOOK_SECRET_SECONDARY;

  if (!primarySecret && !secondarySecret) {
    logger.error("[webhookAuth] Neither WEBHOOK_SECRET_PRIMARY nor WEBHOOK_SECRET_SECONDARY is configured; rejecting inbound webhook");
    return reject(res);
  }

  const signed = signedContent(rawBody, req.headers[SIGNATURE_HEADER]);
  if (!signed) {
    return reject(res);
  }
  const { content, signature } = signed;
  let verified = false;

  if (primarySecret && verifyIngressSignature(content, signature, primarySecret)) {
    verified = true;
  } else if (secondarySecret && verifyIngressSignature(content, signature, secondarySecret)) {
    logger.info("[webhookAuth] Request authenticated using secondary rotated secret");
    verified = true;
  }

  if (!verified) {
    return reject(res);
  }

  let payload;
  try {
    payload = JSON.parse(rawBody.toString("utf8"));
  } catch (_) {
    return res.status(400).json({ success: false, error: "Malformed JSON payload" });
  }

  req.rawBody = rawBody;
  req.body = payload;
  return next();
}

/** Middleware chain for webhook ingress routes: raw capture then verification. */
const webhookAuth = [captureRawBody, verifySignature];

module.exports = { webhookAuth, verifySignature, captureRawBody, SIGNATURE_HEADER };
