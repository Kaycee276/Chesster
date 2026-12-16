const express = require("express");
const router = express.Router();
const tournamentController = require("../controllers/tournamentController");
const { requireAuth } = require("../middleware/authMiddleware");
const {
	validate,
	listTournamentsSchema,
	tournamentIdSchema,
	registerPlayerSchema,
	matchAuditTrailParamsSchema,
} = require("../middleware/validateTournament");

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

module.exports = router;
