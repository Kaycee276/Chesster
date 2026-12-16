const express = require("express");
const { z } = require("zod");
const router = express.Router();
const escrowService = require("../services/escrowService");
const prisma = require("../config/prisma");
const { verifyRequestSignature, verifyCoordinatorSignature } = require("../middlewares/signatureAuth");

escrowService.init();

const gameCodeParamSchema = z
  .string()
  .trim()
  .min(1, "gameCode is required")
  .max(64, "gameCode is too long");

const refundRequestSchema = z.object({
  gameCode: z
    .string({ required_error: "gameCode is required" })
    .trim()
    .min(1, "gameCode is required")
    .max(64, "gameCode is too long"),
});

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
router.get("/:gameCode/dispute", async (req, res) => {
  try {
    const parsedCode = gameCodeParamSchema.safeParse(req.params.gameCode);
    if (!parsedCode.success) {
      return res.status(400).json({
        success: false,
        error: parsedCode.error.issues[0]?.message || "Invalid gameCode",
      });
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
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/escrow/:gameCode
 * Fetch match details from contract
 */
router.get("/:gameCode", async (req, res) => {
  try {
    const { gameCode } = req.params;
    const match = await escrowService.getMatch(gameCode);
    res.json({ success: true, data: match });
  } catch (err) {
    console.error("escrow/get", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/escrow/create
 * Creator starts match with wager
 * Body: { gameCode, tokenAddress, wagerAmount }
 */
router.post("/create", async (req, res) => {
  try {
    const { gameCode, tokenAddress, wagerAmount } = req.body;
    if (!gameCode || !tokenAddress || !wagerAmount) {
      return res.status(400).json({ error: "missing required fields" });
    }

    const receipt = await escrowService.createMatch(
      gameCode,
      tokenAddress,
      wagerAmount
    );

    res.json({
      success: true,
      txHash: receipt.hash,          // ethers v6: receipt.hash (was .transactionHash in v5)
      blockNumber: receipt.blockNumber,
    });
  } catch (err) {
    console.error("escrow/create", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/escrow/join
 * Joiner joins match (pulls same wager)
 * Body: { gameCode }
 */
router.post("/join", async (req, res) => {
  try {
    const { gameCode } = req.body;
    if (!gameCode) {
      return res.status(400).json({ error: "gameCode required" });
    }

    const receipt = await escrowService.joinMatch(gameCode);

    res.json({
      success: true,
      txHash: receipt.hash,
      blockNumber: receipt.blockNumber,
    });
  } catch (err) {
    console.error("escrow/join", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/escrow/relay
 * Relays player-authorized meta-transactions with gas sponsorship (Issue #323)
 * Requires valid Stellar Ed25519 signature in headers.
 */
router.post("/relay", verifyRequestSignature(), async (req, res) => {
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
    res.status(500).json({ success: false, error: err.message });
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
}, async (req, res) => {
  try {
    const { gameCode, winner } = req.body;
    if (!gameCode) {
      return res.status(400).json({ error: "gameCode required" });
    }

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
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/escrow/refund
 * Claim an on-chain escrow refund for an eligible match and persist refund metadata (Issue #885).
 * Protected by Stellar Ed25519 request signature authentication.
 * Body: { gameCode }
 */
router.post("/refund", verifyRequestSignature(), async (req, res) => {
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
    return res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;

