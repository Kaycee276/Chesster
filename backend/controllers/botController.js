const { z } = require("zod");
const botService = require("../services/botService");
const { parseBotFen } = require("../services/botInput");
const gameModel = require("../models/gameModel");

// Worker-pool failures are capacity problems, not bad input (Issue #241, #888).
const BOT_ERROR_STATUS = {
	BOT_TIMEOUT: 504,
	BOT_QUEUE_FULL: 503,
	BOT_POOL_CLOSED: 503,
	ENGINE_UNAVAILABLE: 503,
	BOT_INVALID_INPUT: 400,
};

const analyzePositionSchema = z.object({
	fen: z
		.string({ required_error: "fen is required" })
		.trim()
		.min(1, "fen is required")
		.max(200, "fen is too long"),
	depth: z
		.number({ invalid_type_error: "depth must be an integer between 1 and 18" })
		.int("depth must be an integer between 1 and 18")
		.min(1, "depth must be between 1 and 18")
		.max(18, "depth must be between 1 and 18")
		.default(12),
	multiPv: z
		.number({ invalid_type_error: "multiPv must be an integer between 1 and 5" })
		.int("multiPv must be an integer between 1 and 5")
		.min(1, "multiPv must be between 1 and 5")
		.max(5, "multiPv must be between 1 and 5")
		.default(3),
});

function statusForError(error, fallbackStatus) {
	return BOT_ERROR_STATUS[error && error.code] || fallbackStatus;
}

/** `level` (1-8) takes precedence over the free-form `difficulty`; null means invalid input. */
function difficultyFrom(body) {
	if (body.level === undefined) return body.difficulty;
	return botService.isValidBotLevel(body.level) ? { level: body.level } : null;
}

const INVALID_LEVEL = "level must be an integer from 1 to 8";

class BotController {
	/**
	 * POST /api/bot/move
	 * Stateless mode: body = { board, turn, lastMove?, level? (1-8), difficulty?, moveCount?, depth?, timeLimitMs? }
	 * Alternatively supply { fen, level?, difficulty?, depth?, timeLimitMs? }.
	 * Returns the engine's chosen move without touching the database — lets
	 * a single-player client keep the board on its own side if it wants to.
	 */
	async getMove(req, res) {
		try {
			const body = req.body || {};
			const { board, turn, lastMove, moveCount, fen, depth, timeLimitMs } = body;
			if (fen === undefined && (!board || !turn)) {
				return res.status(400).json({ success: false, error: "board and turn are required" });
			}
			const difficulty = difficultyFrom(body);
			if (difficulty === null) {
				return res.status(400).json({ success: false, error: INVALID_LEVEL });
			}

			const args = [board, turn, lastMove === undefined ? null : lastMove, difficulty, moveCount === undefined ? 0 : moveCount];
			const searchOptions = { depth, timeLimitMs };
			const move = fen === undefined
				? await botService.getBestMove(...(depth === undefined && timeLimitMs === undefined ? args : [...args, searchOptions]))
				: await botService.getBestMoveFromFen(fen, difficulty, searchOptions);
			if (!move) {
				return res.status(200).json({ success: true, data: null, message: "No legal moves (checkmate/stalemate)" });
			}

			res.json({ success: true, data: move });
		} catch (error) {
			res.status(statusForError(error, 500)).json({ success: false, error: error.message });
		}
	}

	/**
	 * POST /api/games/:gameCode/bot-move
	 * Stateful mode: fetches the persisted game, asks the bot for a move on
	 * the side to play, and applies it via the normal gameModel.makeMove
	 * flow (validation, checkmate/stalemate detection, move history, ...).
	 */
	async playBotMove(req, res) {
		try {
			const { gameCode } = req.params;
			const difficulty = difficultyFrom(req.body || {});
			if (difficulty === null) {
				return res.status(400).json({ success: false, error: INVALID_LEVEL });
			}

			const game = await gameModel.getGame(gameCode);
			if (!game) return res.status(404).json({ success: false, error: "Game not found" });
			if (game.status !== "active") {
				return res.status(400).json({ success: false, error: "Game is not active" });
			}

			const move = await botService.getBestMove(
				game.board_state,
				game.current_turn,
				game.last_move || null,
				difficulty,
				game.move_count || 0,
			);

			if (!move) {
				return res.status(200).json({ success: true, data: game, message: "Bot has no legal moves" });
			}

			const updatedGame = await gameModel.makeMove(gameCode, move.from, move.to, move.promotion);

			const io = req.app.get("io");
			io.to(gameCode).emit("game-update", updatedGame);
			io.to(gameCode).emit("bot-move", { gameCode, move });

			res.json({ success: true, data: updatedGame, move });
		} catch (error) {
			res.status(statusForError(error, 400)).json({ success: false, error: error.message });
		}
	}

	/**
	 * POST /api/bot/analyze-position
	 * Run bounded UCI MultiPV analysis for a FEN position (Issue #888).
	 * Body: { fen, depth = 12 (1..18), multiPv = 3 (1..5) }
	 */
	async analyzePosition(req, res) {
		try {
			const parsed = analyzePositionSchema.safeParse(req.body || {});
			if (!parsed.success) {
				return res.status(400).json({
					success: false,
					error: parsed.error.issues[0]?.message || "Invalid analyze-position payload",
					details: parsed.error.issues,
				});
			}

			const { fen, depth, multiPv } = parsed.data;
			const position = parseBotFen(fen);
			const analysis = await botService.analyzePosition(position.fen, { depth, multiPv });

			return res.json({ success: true, data: analysis });
		} catch (error) {
			return res.status(statusForError(error, 500)).json({ success: false, error: error.message });
		}
	}
}

module.exports = new BotController();
