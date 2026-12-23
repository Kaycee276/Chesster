const { Keypair } = require("@stellar/stellar-sdk");
const tournamentModel = require("../models/tournamentModel");
const tournamentService = require("../services/tournamentService");
const replayService = require("../services/replayService");

/** Tournament statuses that still accept new registrations. */
const REGISTRATION_OPEN_STATUSES = ["open"];

/**
 * TournamentController — HTTP handlers for the tournament REST API.
 *
 * Endpoints:
 *   GET  /api/tournaments            -> listTournaments
 *   GET  /api/tournaments/:id        -> getTournamentById
 *   GET  /api/tournaments/:id/bracket-> getTournamentBracket
 *   POST /api/tournaments/:id/register -> registerPlayer
 */
class TournamentController {
	constructor() {
		for (const key of Object.getOwnPropertyNames(Object.getPrototypeOf(this))) {
			if (typeof this[key] === "function" && key !== "constructor") {
				this[key] = this[key].bind(this);
			}
		}
	}

	/** GET /api/tournaments?status=open&limit=20 */
	async listTournaments(req, res, next) {
		try {
			const { status, limit } = req.validated?.query || req.query;
			const tournaments = await tournamentModel.listTournaments({
				status,
				limit: limit ? Number(limit) : 50,
			});
			res.json({ success: true, count: tournaments.length, tournaments });
		} catch (error) {
			next(error);
		}
	}

	/** POST /api/tournaments */
	async createTournament(req, res, next) {
		try {
			const body = req.validated?.body || req.body;
			const startsAtMs = Date.parse(body.startsAt);
			if (!Number.isFinite(startsAtMs)) {
				return res.status(400).json({
					success: false,
					error: "startsAt must be a valid ISO-8601 date",
				});
			}

			const minimumStartMs = Date.now() + 10 * 60 * 1000;
			if (startsAtMs < minimumStartMs) {
				return res.status(400).json({
					success: false,
					error: "startsAt must be at least 10 minutes in the future",
				});
			}

			const format = body.format;
			const maxPlayers = Number(body.maxPlayers);
			if (format === "knockout" && ![4, 8, 16, 32].includes(maxPlayers)) {
				return res.status(400).json({
					success: false,
					error: "maxPlayers must be one of 4, 8, 16, or 32 for knockout tournaments",
				});
			}
			if (format === "swiss" && (!Number.isInteger(maxPlayers) || maxPlayers < 4 || maxPlayers > 64)) {
				return res.status(400).json({
					success: false,
					error: "maxPlayers must be an integer between 4 and 64 for Swiss tournaments",
				});
			}

			const entryFee = Number(body.entryFee ?? 0);
			const name = String(body.name || "").trim();
			if (name.length < 3 || name.length > 120) {
				return res.status(400).json({
					success: false,
					error: "name must be between 3 and 120 characters",
				});
			}
			const coordinatorAddress =
				req.user?.walletAddress || req.user?.address || body.coordinatorAddress || body.walletAddress || null;

			const tournament = await tournamentModel.createTournament({
				name,
				title: name,
				format,
				timeControlPreset: body.timeControlPreset,
				maxPlayers,
				entryFee,
				prizePool: entryFee * maxPlayers,
				startsAt: new Date(startsAtMs).toISOString(),
				coordinatorAddress,
				status: "open",
			});

			const created = {
				...tournament,
				format,
				time_control_preset: body.timeControlPreset,
			};
			return res.status(201).json({ success: true, tournament: created, data: created });
		} catch (error) {
			next(error);
		}
	}

	/** GET /api/tournaments/:id */
	async getTournamentById(req, res, next) {
		try {
			const { id } = req.validated?.params || req.params;
			const tournament = await tournamentModel.getTournamentById(id);
			if (!tournament) {
				return res.status(404).json({ success: false, error: "Tournament not found" });
			}

			const [participants, bracketMatches] = await Promise.all([
				tournamentModel.getParticipants(id),
				tournamentModel.getBracketMatches(id),
			]);

			res.json({
				success: true,
				tournament: {
					...tournament,
					participantCount: participants.length,
					participants,
					bracket_matches: bracketMatches || [],
				},
			});
		} catch (error) {
			next(error);
		}
	}

	/** GET /api/tournaments/:id/pgn */
	async downloadTournamentPgn(req, res, next) {
		try {
			const { id } = req.validated?.params || req.params;
			const tournament = await tournamentModel.getTournamentById(id);
			if (!tournament) return res.status(404).json({ success: false, error: "Tournament not found" });
			const pgn = await replayService.generateTournamentPgnArchive(id);
			res.setHeader("Content-Type", "application/x-chess-pgn; charset=utf-8");
			res.setHeader("Content-Disposition", `attachment; filename="tournament-${id}.pgn"`);
			return res.send(pgn);
		} catch (error) {
			next(error);
		}
	}

	/** GET /api/tournaments/:id/export/csv */
	async exportTournamentCsv(req, res, next) {
		try {
			const { id } = req.validated?.params || req.params;
			const tournament = await tournamentModel.getTournamentById(id);
			if (!tournament) return res.status(404).json({ success: false, error: "Tournament not found" });
			const csv = await tournamentService.generateTournamentCsv(id);
			res.setHeader("Content-Type", "text/csv");
			res.setHeader("Content-Disposition", `attachment; filename="tournament-${id}-report.csv"`);
			return res.send(csv);
		} catch (error) {
			next(error);
		}
	}

	/** GET /api/tournaments/:id/bracket */
	async getTournamentBracket(req, res, next) {
		try {
			const { id } = req.validated?.params || req.params;
			const tournament = await tournamentModel.getTournamentById(id);
			if (!tournament) {
				return res.status(404).json({ success: false, error: "Tournament not found" });
			}

			const bracket = await tournamentService.getBracketTree(id);
			res.json({ success: true, bracket });
		} catch (error) {
			next(error);
		}
	}

	/** GET /api/tournaments/:id/standings */
	async getTournamentStandings(req, res, next) {
		try {
			const { id } = req.validated?.params || req.params;
			const tournament = await tournamentModel.getTournamentById(id);
			if (!tournament) {
				return res.status(404).json({ success: false, error: "Tournament not found" });
			}

			const standings = await tournamentService.getTournamentStandings(id);
			res.json({ success: true, standings });
		} catch (error) {
			next(error);
		}
	}

	/** POST /api/tournaments/:id/register */
	async registerPlayer(req, res, next) {
		try {
			const { id } = req.validated?.params || req.params;
			const { walletAddress, signature } = req.validated?.body || req.body;

			const tournament = await tournamentModel.getTournamentById(id);
			if (!tournament) {
				return res.status(404).json({ success: false, error: "Tournament not found" });
			}

			if (!REGISTRATION_OPEN_STATUSES.includes(tournament.status)) {
				return res.status(409).json({
					success: false,
					error: `Registration is closed for tournaments with status '${tournament.status}'`,
				});
			}

			if (!this.verifyRegistrationSignature(walletAddress, signature)) {
				return res.status(401).json({ success: false, error: "Invalid wallet signature" });
			}

			if (await tournamentModel.isParticipant(id, walletAddress)) {
				return res.status(409).json({
					success: false,
					error: "Wallet is already registered for this tournament",
				});
			}

			const participantCount = await tournamentModel.countParticipants(id);
			if (participantCount >= tournament.max_players) {
				return res.status(409).json({
					success: false,
					error: "Tournament has reached its maximum number of players",
				});
			}

			const { executeWithRetry } = require("../database/transactionRetry");
			const participant = await executeWithRetry(
				async () => tournamentModel.addParticipant(
					id,
					walletAddress,
					participantCount + 1,
				),
				{ context: `register-player-${id}-${walletAddress}` }
			);

			res.status(201).json({
				success: true,
				participant,
				participantCount: participantCount + 1,
			});
		} catch (error) {
			next(error);
		}
	}

	/** DELETE /api/tournaments/:id/register */
	async checkIn(req, res, next) {
		try {
			const wallet = req.user?.walletAddress || req.user?.wallet_address || req.user?.address;
			const participant = await tournamentService.checkInParticipant(req.params.id, wallet);
			return res.json({ success: true, participant });
		} catch (error) { if (error.statusCode) return res.status(error.statusCode).json({ success: false, error: error.message }); next(error); }
	}

	async withdrawPlayer(req, res, next) {
		try {
			const { id } = req.validated?.params || req.params;
			const walletAddress =
				req.user?.walletAddress || req.user?.wallet_address || req.body?.walletAddress;
			if (!walletAddress) {
				return res.status(400).json({ success: false, error: "walletAddress is required" });
			}

			const result = await tournamentService.withdrawPlayer(id, walletAddress, {
				io: req.app?.get?.("io") || null,
			});

			return res.json({ success: true, ...result });
		} catch (error) {
			if (error.statusCode) {
				return res.status(error.statusCode).json({ success: false, error: error.message });
			}
			next(error);
		}
	}

	/** POST /api/tournaments/:id/advance */
	async advanceRound(req, res, next) {
		try {
			const { id } = req.validated?.params || req.params;
			const { completedMatchId, winnerAddress, nextRound } = req.validated?.body || req.body;
			const { executeWithRetry } = require("../database/transactionRetry");

			const result = await executeWithRetry(
				async () => {
					if (completedMatchId && winnerAddress) {
						return await tournamentService.advanceMatchWinner(id, completedMatchId, winnerAddress);
					}
					return await tournamentModel.advanceRound(id, nextRound);
				},
				{ context: `advance-round-${id}` }
			);

			res.json({ success: true, result });
		} catch (error) {
			next(error);
		}
	}

	/** PUT /api/tournaments/:id/participants/:address/score */
	async updateParticipantScore(req, res, next) {
		try {
			const { id, address } = req.validated?.params || req.params;
			const { scoreDelta, score, status } = req.validated?.body || req.body;
			const { executeWithRetry } = require("../database/transactionRetry");

			const participant = await executeWithRetry(
				async () => {
					return await tournamentModel.updateParticipantScore(id, address, { scoreDelta, score, status });
				},
				{ context: `update-participant-score-${id}-${address}` }
			);

			res.json({ success: true, participant });
		} catch (error) {
			next(error);
		}
	}

	/**
	 * Verify a base64 signature over the canonical registration message using
	 * the Stellar public key supplied as `walletAddress`.
	 */
	verifyRegistrationSignature(walletAddress, signature) {
		if (!walletAddress || !signature) return false;

		let keypair;
		try {
			keypair = Keypair.fromPublicKey(walletAddress);
		} catch {
			return false;
		}

		try {
			return keypair.verify(
				Buffer.from(this.registrationMessage(walletAddress), "utf8"),
				Buffer.from(signature, "base64"),
			);
		} catch {
			return false;
		}
	}

	/** Canonical message a player signs to register for a tournament. */
	registrationMessage(walletAddress) {
		return `Chesster tournament registration\naddress: ${walletAddress}`;
	}

	/** GET /api/tournaments/:tournamentId/matches/:matchId/audit-trail */
	async getMatchAuditTrail(req, res, next) {
		try {
			const { tournamentId, matchId } = req.validated?.params || req.params;
			const auditService = require("../services/auditService");
			const supabase = require("../config/supabase");

			let match = await tournamentModel.getMatchById(matchId);
			const gameId = match?.game_code || match?.game_id || matchId;

			const { data: moveRows } = await supabase
				.from("moves")
				.select("*")
				.eq("game_id", gameId)
				.order("move_number", { ascending: true });

			const moves = (moveRows || []).map((m, idx) => ({
				idx,
				ply: m.move_number !== undefined ? m.move_number : idx + 1,
				uci: m.uci || (m.from_position && m.to_position ? `${m.from_position}${m.to_position}` : ""),
				timestamp: m.created_at || (m.timestamp !== undefined ? m.timestamp : new Date().toISOString()),
				whiteClock: m.white_clock !== undefined ? m.white_clock : (m.whiteClock !== undefined ? m.whiteClock : 300),
				blackClock: m.black_clock !== undefined ? m.black_clock : (m.blackClock !== undefined ? m.blackClock : 300),
				from: m.from_position,
				to: m.to_position,
				piece: m.piece,
			}));

			const serverKeypair = process.env.COORDINATOR_SECRET_KEY
				? Keypair.fromSecret(process.env.COORDINATOR_SECRET_KEY)
				: Keypair.random();

			const manifest = auditService.generateAuditManifest(
				{ id: matchId, tournamentId },
				moves,
				serverKeypair
			);

			res.json({
				success: true,
				...manifest,
				manifest,
			});
		} catch (error) {
			next(error);
		}
	}
}

module.exports = new TournamentController();
module.exports.REGISTRATION_OPEN_STATUSES = REGISTRATION_OPEN_STATUSES;
