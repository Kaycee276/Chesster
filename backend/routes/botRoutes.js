const express = require("express");
const router = express.Router();
const botController = require("../controllers/botController");
const { createRateLimiter } = require("../middleware/rateLimiter");

const analyzePositionLimiter = createRateLimiter({
	windowMs: Number(process.env.BOT_ANALYZE_RATE_LIMIT_WINDOW_MS) || 60 * 1000,
	max: Number(process.env.BOT_ANALYZE_RATE_LIMIT_MAX) || 30,
	message: "Too many position analysis requests, please try again later.",
});

router.post("/bot/move", botController.getMove);
router.post("/bot/analyze-position", analyzePositionLimiter, botController.analyzePosition);
router.post("/games/:gameCode/bot-move", botController.playBotMove);

module.exports = router;
module.exports.analyzePositionLimiter = analyzePositionLimiter;
