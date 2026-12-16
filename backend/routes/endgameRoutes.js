const express = require("express");
const router = express.Router();
const endgameService = require("../services/endgameService");
const { createRateLimiter } = require("../middleware/rateLimiter");

const probeLimiter = createRateLimiter({
	windowMs: 60 * 1000,
	max: 60,
	message: "Too many tablebase probe requests, please try again shortly.",
});

router.get("/probe", probeLimiter, async (req, res) => {
	try {
		const fen = typeof req.query.fen === "string" ? req.query.fen.trim() : "";
		if (!fen) {
			return res.status(400).json({ success: false, error: "fen query parameter is required" });
		}

		const result = await endgameService.probe(fen);
		return res.json({ success: true, data: result });
	} catch (error) {
		const status = error.statusCode || 500;
		return res.status(status).json({
			success: false,
			degraded: Boolean(error.degraded),
			error: error.message,
		});
	}
});

module.exports = router;
