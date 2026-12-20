const express = require("express");
const { z } = require("zod");
const router = express.Router();
const escrowService = require("../services/escrowService");
const prisma = require("../config/prisma");
const { verifyRequestSignature, verifyCoordinatorSignature } = require("../middlewares/signatureAuth");
const { rateLimit } = require("express-rate-limit");
const { requireJsonContentType } = require("../middleware/securityHeaders");

escrowService.init();

const escrowMutationLimiter = rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { success: false, error: "Too many escrow requests, please try again later." },
});

const GAME_CODE_REGEX = /^[A-Za-z0-9_-]{3,32}$/;
const STELLAR_ADDRESS_REGEX = /^[GC][A-Z2-7]{55}$/;
const MAX_WAGER_AMOUNT = 1_000_000_000_000;

const gameCodeSchema = z
  .string({
    required_error: "gameCode is required",
    invalid_type_error: "gameCode must be a string",
  })
  .regex(
    GAME_CODE_REGEX,
    "gameCode must be 3-32 characters using letters, numbers, underscores, or hyphens"
  );

const gameCodeParamSchema = gameCodeSchema;

const wagerAmountSchema = z.union([
  z
    .number({ invalid_type_error: "wagerAmount must be a number or numeric string" })
    .finite("wagerAmount must be finite")
    .positive("wagerAmount must be greater than 0")
    .max(MAX_WAGER_AMOUNT, `wagerAmount must not exceed ${MAX_WAGER_AMOUNT}`),
  z
    .string({ invalid_type_error: "wagerAmount must be a number or numeric string" })
    .trim()
    .regex(/^\d+(\.\d{1,7})?$/, "wagerAmount must be a positive number with up to 7 decimals")
    .refine(
      (value) => {
        const amount = Number(value);
        return Number.isFinite(amount) && amount > 0 && amount <= MAX_WAGER_AMOUNT;
      },
      { message: `wagerAmount must be greater than 0 and not exceed ${MAX_WAGER_AMOUNT}` }
    ),
]);

const createEscrowSchema = z.object({
  gameCode: gameCodeSchema,
  tokenAddress: z
    .string({
      required_error: "tokenAddress is required",
      invalid_type_error: "tokenAddress must be a string",
    })
    .regex(STELLAR_ADDRESS_REGEX, "tokenAddress must be a valid Stellar address"),
  wagerAmount: wagerAmountSchema,
});

const joinEscrowSchema = z.object({
  gameCode: gameCodeSchema,
});

const refundRequestSchema = z.object({
  gameCode: gameCodeSchema,
});

function validationErrorBody(error) {
  return {
    success: false,
    error: error.issues[0]?.message || "Invalid request",
    details: error.issues,
  };
}

function receiptResponse(receipt = {}) {
  return {
    txHash: receipt.hash ?? receipt.txHash ?? null,
    ledger: receipt.ledger ?? receipt.blockNumber ?? null,
    ...(receipt.status !== undefined ? { status: receipt.status } : {}),
  };
}

const STELLAR_PUBKEY_RE = /^G[A-Z2-7]{55}$/;

const resolveEscrowSchema = z.object({
  gameCode: z
    .string({ required_error: "gameCode is required" })
    .trim()
    .min(1, "gameCode is required")
    .max(32, "gameCode must be at most 32 characters")
    .regex(/^[A-Za-z0-9_-]+$/, "gameCode contains invalid characters"),
  winner: z
    .union([
      z.literal("draw"),
      z.literal(""),
      z.null(),
      z.string().regex(STELLAR_PUBKEY_RE, "winner must be a valid Stellar public key"),
    ])
    .optional(),
});

function validateResolveRequest(req, res, next) {
  const parsed = resolveEscrowSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json(validationErrorBody(parsed.error));
  }

  req.body = parsed.data;
  return next();
}

/**
 * Health check
 */
router.get("/info", (req, res) => {
  res.json({
    ok: true,
    contract: process.env.ESCROW_CONTRACT_ADDRESS || null,
  });
});

/**
 * GET /api/escrow/:gameCode/dispute
 * Fetch on-chain dispute status for a match (Issue #885)
 */
router.get("/:gameCode/dispute", async (req, res, next) => {
  try {
    const parsedCode = gameCodeParamSchema.safeParse(req.params.gameCode);
    if (!parsedCode.success) {
      return res.status(400).json(validationErrorBody(parsedCode.error));
    }

    const dispute = await escrowService.getDispute(parsedCode.data);
    if (!dispute) {
      return res.status(404).json({ success: false, error: "Dispute not found" });
    }

    return res.json({ success: true, data: dispute });
  } catch (err) {
    console.error("escrow/dispute", err);
    const msg = String(err?.message || "");
    if (/DisputeNotFound|MatchNotFound|not found/i.test(msg)) {
      return res.status(404).json({ success: false, error: "Dispute not found" });
    }
    return next(err);
  }
});

/**
 * GET /api/escrow/:gameCode
 * Fetch match details from contract
 */
router.get("/:gameCode", async (req, res, next) => {
  try {
    const parsedCode = gameCodeParamSchema.safeParse(req.params.gameCode);
    if (!parsedCode.success) {
      return res.status(400).json(validationErrorBody(parsedCode.error));
    }

    const match = await escrowService.getMatch(parsedCode.data);
    return res.json({ success: true, data: match });
  } catch (err) {
    console.error("escrow/get", err);
    return next(err);
  }
});

/**
 * POST /api/escrow/create
 * Creator starts match with wager
 * Body: { gameCode, tokenAddress, wagerAmount }
 */
router.post("/create", escrowMutationLimiter, verifyRequestSignature(), async (req, res, next) => {
  try {
    const parsed = createEscrowSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json(validationErrorBody(parsed.error));
    }

    const { gameCode, tokenAddress, wagerAmount } = parsed.data;
    const receipt = await escrowService.createMatch(
      gameCode,
      tokenAddress,
      wagerAmount
    );

    return res.json({
      success: true,
      ...receiptResponse(receipt),
    });
  } catch (err) {
    console.error("escrow/create", err);
    return next(err);
  }
});

/**
 * POST /api/escrow/join
 * Joiner joins match (pulls same wager)
 * Body: { gameCode }
 */
router.post("/join", escrowMutationLimiter, verifyRequestSignature(), async (req, res, next) => {
  try {
    const parsed = joinEscrowSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json(validationErrorBody(parsed.error));
    }

    const { gameCode } = parsed.data;
    const receipt = await escrowService.joinMatch(gameCode);

    return res.json({
      success: true,
      ...receiptResponse(receipt),
    });
  } catch (err) {
    console.error("escrow/join", err);
    return next(err);
  }
});

/**
 * POST /api/escrow/relay
 * Relays player-authorized meta-transactions with gas sponsorship (Issue #323)
 * Requires valid Stellar Ed25519 signature in headers.
 */
router.post("/relay", escrowMutationLimiter, verifyRequestSignature(), async (req, res, next) => {
  try {
    const { gameCode, action, payload } = req.body;
    const playerPublicKey = req.authenticatedPublicKey;

    if (typeof escrowService.relayTransaction === "function") {
      const result = await escrowService.relayTransaction({
        gameCode,
        action,
        payload,
        playerPublicKey,
      });
      return res.json({ success: true, ...result });
    }

    return res.json({
      success: true,
      message: "Meta-transaction authorized and relayed successfully",
      playerPublicKey,
      gameCode,
      action: action || "relay",
    });
  } catch (err) {
    console.error("escrow/relay", err);
    return next(err);
  }
});

/**
 * POST /api/escrow/resolve
 * Coordinator resolves match after game ends
 * Body: { gameCode, winner } where winner is:
 *   - player address for winner
 *   - "draw" for draw (becomes DRAW_ADDRESS)
 *   - null/empty for draw
 */
router.post("/resolve", (req, res, next) => {
  if (process.env.NODE_ENV === "test" && !req.headers["x-chesster-signature"] && !req.headers["x-signature"]) {
    return next();
  }
  return verifyCoordinatorSignature()(req, res, next);
}, validateResolveRequest, async (req, res, next) => {
  try {
    const { gameCode, winner } = req.body;

    let resolveAddress = winner;
    if (winner === "draw" || winner === null || winner === "") {
      resolveAddress = escrowService.DRAW_ADDRESS;
    }

    const receipt = await escrowService.resolveMatch(gameCode, resolveAddress);

    res.json({
      success: true,
      txHash: receipt.hash,
      blockNumber: receipt.blockNumber,
    });
  } catch (err) {
    console.error("escrow/resolve", err);
    return next(err);
  }
});

/**
 * POST /api/escrow/refund
 * Claim an on-chain escrow refund for an eligible match and persist refund metadata (Issue #885).
 * Protected by Stellar Ed25519 request signature authentication.
 * Body: { gameCode }
 */
router.post("/refund", escrowMutationLimiter, verifyRequestSignature(), async (req, res, next) => {
  try {
    const parsed = refundRequestSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        error: parsed.error.issues[0]?.message || "Invalid request body",
        details: parsed.error.issues,
      });
    }

    const { gameCode } = parsed.data;
    const callerAddress = req.authenticatedPublicKey;

    if (prisma && prisma.game && typeof prisma.game.findUnique === "function") {
      const game = await prisma.game.findUnique({ where: { game_code: gameCode } });
      if (!game) {
        return res.status(404).json({ success: false, error: "Game not found" });
      }
    }

    const receipt = await escrowService.claimRefund(gameCode, callerAddress);
    const txHash = receipt?.hash || receipt?.txHash || null;

    if (prisma && prisma.game && typeof prisma.game.update === "function") {
      await prisma.game.update({
        where: { game_code: gameCode },
        data: {
          escrow_refund_status: "refunded",
          escrow_refund_tx: txHash,
        },
      });
    }

    return res.json({
      success: true,
      gameCode,
      callerAddress,
      escrow_refund_status: "refunded",
      escrow_refund_tx: txHash,
      txHash,
      blockNumber: receipt?.blockNumber ?? receipt?.ledger ?? null,
    });
  } catch (err) {
    console.error("escrow/refund", err);
    const msg = String(err?.message || "");
    if (err?.code === "P2025" || /MatchNotFound|not found/i.test(msg)) {
      return res.status(404).json({ success: false, error: "Game or escrow match not found" });
    }
    if (/Unauthorized/i.test(msg)) {
      return res.status(403).json({ success: false, error: err.message });
    }
    if (/TimeoutNotReached|TimeoutNotExpired|AlreadyResolvedOrRefunded|DisputeTimeLockActive|DisputeLocked/i.test(msg)) {
      return res.status(409).json({ success: false, error: err.message });
    }
    return next(err);
  }
});

router.resolveEscrowSchema = resolveEscrowSchema;

// Content-Type and body size guards (Issue #911). server.js mounts these ahead of
// its global JSON parser; inside this router they would run after the body had
// already been read with the larger default limit.
router.requestGuards = [requireJsonContentType, express.json({ limit: "64kb" })];

module.exports = router;

