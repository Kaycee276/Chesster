const express = require("express");
const router = express.Router();
const tournamentController = require("../controllers/tournamentController");
const { requireAuth } = require("../middleware/authMiddleware");
const { createRateLimiter } = require("../middleware/rateLimiter");
const {
	validate,
	listTournamentsSchema,
	createTournamentSchema,
	tournamentIdSchema,
	registerPlayerSchema,
	matchAuditTrailParamsSchema,
} = require("../middleware/validateTournament");

const createTournamentLimiter = createRateLimiter({
	windowMs: Number(process.env.TOURNAMENT_CREATE_RATE_LIMIT_WINDOW_MS) || 60 * 1000,
	max: Number(process.env.TOURNAMENT_CREATE_RATE_LIMIT_MAX) || 10,
	message: "Too many tournament creation requests, please try again later.",
});

router.get(
	"/tournaments/:tournamentId/matches/:matchId/audit-trail",
	validate(matchAuditTrailParamsSchema, "params"),
	tournamentController.getMatchAuditTrail,
);

router.get(
	"/tournaments",
	validate(listTournamentsSchema, "query"),
	tournamentController.listTournaments,
);

router.post(
	"/tournaments",
	createTournamentLimiter,
	validate(createTournamentSchema, "body"),
	tournamentController.createTournament,
);

router.get(
	"/tournaments/:id/pgn",
	validate(tournamentIdSchema, "params"),
	tournamentController.downloadTournamentPgn,
);

router.get(
	"/tournaments/:id/export/csv",
	validate(tournamentIdSchema, "params"),
	tournamentController.exportTournamentCsv,
);

router.get(
	"/tournaments/:id",
	validate(tournamentIdSchema, "params"),
	tournamentController.getTournamentById,
);

router.get(
	"/tournaments/:id/bracket",
	validate(tournamentIdSchema, "params"),
	tournamentController.getTournamentBracket,
);

router.get(
	"/tournaments/:id/standings",
	validate(tournamentIdSchema, "params"),
	tournamentController.getTournamentStandings,
);

router.post(
	"/tournaments/:id/register",
	validate(tournamentIdSchema, "params"),
	validate(registerPlayerSchema, "body"),
	tournamentController.registerPlayer,
);

router.delete(
	"/tournaments/:id/register",
	requireAuth,
	validate(tournamentIdSchema, "params"),
	tournamentController.withdrawPlayer,
);

router.post(
	"/tournaments/:id/check-in",
	requireAuth,
	validate(tournamentIdSchema, "params"),
	tournamentController.checkIn,
);

module.exports = router;
module.exports.createTournamentLimiter = createTournamentLimiter;
