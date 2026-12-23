const crypto = require("crypto");
const puzzleModel = require("../models/puzzleModel");
const userModel = require("../models/userModel");

const DAILY_CACHE_CONTROL = "public, max-age=300, stale-while-revalidate=60";

function buildPuzzleEtag(puzzle) {
	const hash = crypto
		.createHash("md5")
		.update(String(puzzle.id || "") + String(puzzle.date || ""))
		.digest("hex");
	return `"${hash}"`;
}

function buildLegacyPuzzleEtag(puzzle) {
	const hash = crypto
		.createHash("md5")
		.update(String(puzzle.id || "") + String(puzzle.fen || "") + String(puzzle.date || ""))
		.digest("hex");
	return `"${hash}"`;
}

// Honors comma-separated lists, weak validators (W/) and the "*" wildcard.
function etagMatches(header, etag, legacyEtag = null) {
	if (!header) return false;
	return header
		.split(",")
		.map((candidate) => candidate.trim().replace(/^W\//, ""))
		.some((candidate) => candidate === "*" || candidate === etag || (legacyEtag && candidate === legacyEtag));
}

function puzzleCacheControlMiddleware(maxAge = 300, staleWhileRevalidate = 60) {
	const headerValue = `public, max-age=${maxAge}, stale-while-revalidate=${staleWhileRevalidate}`;
	return (_req, res, next) => {
		res.locals.puzzleCacheControl = headerValue;
		next();
	};
}

const UCI_MOVE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PIECE_NAMES = Object.freeze({ p: "Pawn", n: "Knight", b: "Bishop", r: "Rook", q: "Queen", k: "King" });

function getPieceAtSquare(fen, square) {
	const rows = String(fen || "").split(" ")[0].split("/");
	if (rows.length !== 8 || !/^[a-h][1-8]$/.test(square)) return null;
	const targetFile = square.charCodeAt(0) - 97;
	const targetRank = 8 - Number(square[1]);
	let file = 0;
	for (const token of rows[targetRank]) {
		if (/\d/.test(token)) file += Number(token);
		else {
			if (file === targetFile) return PIECE_NAMES[token.toLowerCase()] || null;
			file += 1;
		}
	}
	return null;
}
const ALLOWED_PUZZLE_THEMES = Object.freeze({
	fork: "fork",
	pin: "pin",
	skewer: "skewer",
	matein1: "mateIn1",
	matein2: "mateIn2",
	matein3: "mateIn3",
	endgame: "endgame",
	discoveredattack: "discoveredAttack",
	doublecheck: "doubleCheck",
	sacrifice: "sacrifice",
	deflection: "deflection",
	attraction: "attraction",
	backrankmate: "backRankMate",
	promotion: "promotion",
	zugzwang: "zugzwang",
	opening: "opening",
	middlegame: "middlegame",
	tactics: "tactics",
	trappedpiece: "trappedPiece",
	hangingpiece: "hangingPiece",
});

function normalizeMoves(moves) {
	if (!Array.isArray(moves) || moves.length === 0) {
		throw new Error("moves must be a non-empty array of UCI moves");
	}
	return moves.map((move) => {
		const normalized = String(move).trim().toLowerCase();
		if (!UCI_MOVE.test(normalized)) throw new Error(`Invalid UCI move: ${move}`);
		return normalized;
	});
}

class PuzzleController {
	async getPuzzleHint(req, res) {
		if (!UUID_RE.test(req.params.id)) {
			return res.status(400).json({ success: false, error: "Puzzle id must be a valid UUID" });
		}
		const step = req.query.step === undefined ? 0 : Number(req.query.step);
		if (!Number.isInteger(step) || step < 0) {
			return res.status(400).json({ success: false, error: "step must be a non-negative integer" });
		}
		try {
			const puzzle = await puzzleModel.getById(req.params.id);
			if (!puzzle) return res.status(404).json({ success: false, error: "Puzzle not found" });
			const moves = normalizeMoves(puzzle.solution_moves);
			if (step >= moves.length) {
				return res.status(400).json({ success: false, error: "step is outside the solution" });
			}
			const fromSquare = moves[step].slice(0, 2);
			const piece = getPieceAtSquare(puzzle.fen, fromSquare);
			if (!piece) return res.status(400).json({ success: false, error: "Unable to resolve hint piece" });
			return res.json({ success: true, data: { step, fromSquare, piece } });
		} catch (error) {
			return res.status(500).json({ success: false, error: error.message });
		}
	}

  async getAdaptivePuzzle(req, res) {
    const targetRating = req.query.targetRating !== undefined ? Number(req.query.targetRating) : undefined;
    const range = req.query.range === undefined ? 100 : Number(req.query.range);
    const excludeId = req.query.excludeId;

    const hasMinRating = req.query.minRating !== undefined && req.query.minRating !== "";
    const hasMaxRating = req.query.maxRating !== undefined && req.query.maxRating !== "";
    const rawMinRating = hasMinRating ? Number(req.query.minRating) : undefined;
    const rawMaxRating = hasMaxRating ? Number(req.query.maxRating) : undefined;

    if (
      (hasMinRating && !Number.isInteger(rawMinRating)) ||
      (hasMaxRating && !Number.isInteger(rawMaxRating))
    ) {
      return res.status(400).json({ success: false, error: "minRating and maxRating must be integers." });
    }

    const minRating = rawMinRating !== undefined ? Math.min(3200, Math.max(400, rawMinRating)) : undefined;
    const maxRating = rawMaxRating !== undefined ? Math.min(3200, Math.max(400, rawMaxRating)) : undefined;

    if (minRating !== undefined && maxRating !== undefined && minRating > maxRating) {
      return res.status(400).json({ success: false, error: "minRating must be <= maxRating." });
    }

    let themes = [];
    if (req.query.theme !== undefined && String(req.query.theme).trim() !== "") {
      const rawThemes = String(req.query.theme)
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 5);
      for (const raw of rawThemes) {
        const canonical = ALLOWED_PUZZLE_THEMES[raw.toLowerCase()];
        if (!canonical) {
          return res.status(400).json({ success: false, error: `Invalid puzzle theme: ${raw}` });
        }
        if (!themes.includes(canonical)) themes.push(canonical);
      }
    }

    let excludeIds = [];
    if (req.query.excludeIds !== undefined && String(req.query.excludeIds).trim() !== "") {
      excludeIds = String(req.query.excludeIds)
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean)
        .slice(0, 50);
      if (excludeIds.some((id) => !UUID_RE.test(id))) {
        return res.status(400).json({ success: false, error: "excludeIds must be valid UUIDs." });
      }
    }

    const effectiveTargetRating =
      targetRating !== undefined && req.query.targetRating !== ""
        ? targetRating
        : minRating !== undefined && maxRating !== undefined
          ? Math.round((minRating + maxRating) / 2)
          : minRating ?? maxRating;

    if (
      !Number.isFinite(effectiveTargetRating) ||
      !Number.isInteger(range) ||
      range < 1 ||
      range > 500 ||
      (excludeId !== undefined && (typeof excludeId !== "string" || !UUID_RE.test(excludeId)))
    ) {
      return res.status(400).json({ success: false, error: "Provide a targetRating, range from 1 to 500, and a valid optional excludeId." });
    }

    const hasExtraFilters = themes.length > 0 || minRating !== undefined || maxRating !== undefined || excludeIds.length > 0;
    try {
      const puzzle = hasExtraFilters
        ? await puzzleModel.getAdaptivePuzzle(effectiveTargetRating, range, excludeId, {
            themes,
            minRating,
            maxRating,
            excludeIds,
          })
        : await puzzleModel.getAdaptivePuzzle(effectiveTargetRating, range, excludeId);
      if (!puzzle) return res.status(404).json({ success: false, error: "No puzzles available in this rating range." });
      const sideToMove = puzzle.side_to_move;
      const solution = normalizeMoves(puzzle.solution_moves).map((move, index) => {
        const square = (file, rank) => [8 - Number(rank), file.charCodeAt(0) - 97];
        const promotion = move[4];
        const white = (index % 2 === 0) === (sideToMove === "white");
        return { from: square(move[0], move[1]), to: square(move[2], move[3]),
          ...(promotion ? { promotion: white ? promotion.toUpperCase() : promotion } : {}) };
      });
      // This line serves local practice only. Server rewards still use authenticated verification.
      return res.json({ success: true, data: { id: puzzle.id, fen: puzzle.fen,
        sideToMove, rating: puzzle.rating, themes: puzzle.theme_tags || [], solution } });
    } catch (error) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }

	async getPuzzleThemes(_req, res) {
		try {
			const themes = await puzzleModel.getThemes();
			res.setHeader("Cache-Control", res.locals?.puzzleCacheControl || DAILY_CACHE_CONTROL);
			return res.json({ success: true, data: themes });
		} catch (error) {
			return res.status(500).json({ success: false, error: error.message });
		}
	}

	async getDailyPuzzle(req, res) {
		try {
			const puzzle = await puzzleModel.getDailyPuzzle(new Date());
			if (!puzzle) {
				return res.status(404).json({ success: false, error: "No daily puzzle available" });
			}
			const etag = buildPuzzleEtag(puzzle);
			const legacyEtag = buildLegacyPuzzleEtag(puzzle);
			res.setHeader("Cache-Control", res.locals?.puzzleCacheControl || DAILY_CACHE_CONTROL);
			res.setHeader("ETag", etag);
			if (etagMatches(req.headers["if-none-match"], etag, legacyEtag)) {
				return res.status(304).end();
			}
			return res.json({
				success: true,
				data: {
					id: puzzle.id,
					fen: puzzle.fen,
					sideToMove: puzzle.side_to_move,
					rating: puzzle.rating,
					date: puzzle.date,
				},
			});
		} catch (error) {
			return res.status(500).json({ success: false, error: error.message });
		}
	}

	async verifyPuzzleSolution(req, res) {
		try {
			const submittedMoves = normalizeMoves(req.body?.moves);
			const puzzle = await puzzleModel.getById(req.params.id);
			if (!puzzle) {
				return res.status(404).json({ success: false, error: "Puzzle not found" });
			}

			const solution = (puzzle.solution_moves || []).map((move) => String(move).toLowerCase());
			const correct = submittedMoves.length === solution.length
				&& submittedMoves.every((move, index) => move === solution[index]);

			if (!correct) return res.json({ success: true, correct: false, reward: null });

			const solvedOn = new Date().toISOString().slice(0, 10);
			const reward = await userModel.recordPuzzleSolve(
				req.user.address,
				puzzle.id,
				solvedOn,
				10,
			);
			return res.json({ success: true, correct: true, reward });
		} catch (error) {
			const status = /moves|UCI/.test(error.message) ? 400 : 500;
			return res.status(status).json({ success: false, error: error.message });
		}
	}
}

module.exports = new PuzzleController();
module.exports.normalizeMoves = normalizeMoves;
module.exports.buildPuzzleEtag = buildPuzzleEtag;
module.exports.etagMatches = etagMatches;
module.exports.puzzleCacheControlMiddleware = puzzleCacheControlMiddleware;
module.exports.getPieceAtSquare = getPieceAtSquare;
