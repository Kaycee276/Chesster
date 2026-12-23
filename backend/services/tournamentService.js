const tournamentModel = require("../models/tournamentModel");
const gameModel = require("../models/gameModel");
const escrowService = require("./escrowService");
const notificationService = require("./notificationService");
const { withLock } = require("../utils/distributedLock");
const logger = require("../utils/logger");

const REFUND_BATCH_SIZE = 5;
const WITHDRAWAL_CUTOFF_MS = 5 * 60 * 1000;

class TournamentService {
	async checkInParticipant(tournamentId, walletAddress, now = new Date()) {
		const tournament = await tournamentModel.getTournamentById(tournamentId);
		if (!tournament) { const err = new Error("Tournament not found"); err.statusCode = 404; throw err; }
		const deadline = tournament.check_in_deadline_at ? new Date(tournament.check_in_deadline_at) : new Date(new Date(tournament.starts_at).getTime() - 2 * 60 * 1000);
		if (now > deadline) { const err = new Error("Tournament check-in has closed"); err.statusCode = 409; throw err; }
		const participant = await tournamentModel.checkInParticipant(tournamentId, walletAddress, now.toISOString());
		if (!participant) { const err = new Error("Active tournament registration not found"); err.statusCode = 404; throw err; }
		return participant;
	}

	async finalizeTournamentCheckIns(tournamentId, { io = null } = {}) {
		const tournament = await tournamentModel.getTournamentById(tournamentId);
		if (!tournament) throw new Error("Tournament not found");
		const participants = await tournamentModel.getParticipants(tournamentId);
		const active = participants.filter((p) => p.status === "active");
		const checkedIn = active.filter((p) => p.checked_in_at);
		const noShows = active.filter((p) => !p.checked_in_at);
		for (const player of noShows) await tournamentModel.updateParticipantStatus(tournamentId, player.wallet_address, "no_show");
		const fee = Number(tournament.entry_fee || 0);
		if (fee > 0 && noShows.length) await tournamentModel.ensureRefundEntries(noShows.map((p) => ({ tournament_id: tournamentId, wallet_address: p.wallet_address, amount: fee })));
		if (checkedIn.length < 2) await this.cancelTournament(tournamentId, "Fewer than two players checked in", { io });
		await tournamentModel.markCheckInsFinalized(tournamentId);
		broadcastTournamentEvent(io, tournamentId, "tournament:checkin_closed", { checkedIn: checkedIn.length, noShows: noShows.length });
		return { checkedIn: checkedIn.length, noShows: noShows.length, cancelled: checkedIn.length < 2 };
	}
	/**
	 * Registers a player as active or waitlisted if the tournament is full (Issue #832).
	 */
	async registerWithWaitlist(tournamentId, walletAddress, { allowWaitlist = true } = {}) {
		const tournament = await tournamentModel.getTournamentById(tournamentId);
		if (!tournament) {
			const err = new Error("Tournament not found");
			err.statusCode = 404;
			throw err;
		}
		if (tournament.status !== "open") {
			const err = new Error(`Registration is closed for tournaments with status '${tournament.status}'`);
			err.statusCode = 409;
			throw err;
		}
		if (await tournamentModel.isParticipant(tournamentId, walletAddress)) {
			const err = new Error("Wallet is already registered for this tournament");
			err.statusCode = 409;
			throw err;
		}

		const activeCount = await tournamentModel.countParticipantsByStatus(tournamentId, "active");
		if (activeCount < tournament.max_players) {
			const participant = await tournamentModel.addParticipant(
				tournamentId,
				walletAddress,
				activeCount + 1,
				"active",
			);
			return { participant, status: "active", participantCount: activeCount + 1 };
		}

		if (!allowWaitlist) {
			const err = new Error("Tournament has reached its maximum number of players");
			err.statusCode = 409;
			throw err;
		}

		const waitlistCap = Math.floor(tournament.max_players / 2);
		const waitlistedCount = await tournamentModel.countParticipantsByStatus(tournamentId, "waitlisted");
		if (waitlistedCount >= waitlistCap) {
			const err = new Error("Tournament and waitlist are full");
			err.statusCode = 409;
			throw err;
		}

		const participant = await tournamentModel.addParticipant(
			tournamentId,
			walletAddress,
			null,
			"waitlisted",
		);
		return { participant, status: "waitlisted", waitlistPosition: waitlistedCount + 1 };
	}

	/**
	 * Withdraws a registered player before tournament start and promotes the earliest
	 * waitlisted participant in FIFO order (Issue #832).
	 */
	async withdrawPlayer(tournamentId, walletAddress, { io = null } = {}) {
		return await withLock(`tournament:withdraw:${tournamentId}`, 3000, async () => {
			const tournament = await tournamentModel.getTournamentById(tournamentId);
			if (!tournament) {
				const err = new Error("Tournament not found");
				err.statusCode = 404;
				throw err;
			}
			if (tournament.status !== "open") {
				const err = new Error("Cannot withdraw from a tournament that is not open");
				err.statusCode = 409;
				throw err;
			}

			const startsAt = tournament.starts_at || tournament.startsAt;
			if (startsAt) {
				const timeUntilStart = new Date(startsAt).getTime() - Date.now();
				if (timeUntilStart < WITHDRAWAL_CUTOFF_MS) {
					const err = new Error("Withdrawals are closed within 5 minutes of tournament start");
					err.statusCode = 400;
					throw err;
				}
			}

			const isRegistered = await tournamentModel.isParticipant(tournamentId, walletAddress);
			if (!isRegistered) {
				const err = new Error("Player is not registered in this tournament");
				err.statusCode = 404;
				throw err;
			}

			await tournamentModel.updateParticipantStatus(tournamentId, walletAddress, "withdrawn");

			const fee = Number(tournament.entry_fee ?? tournament.entryFee ?? 0);
			if (fee > 0) {
				await tournamentModel.ensureRefundEntries([
					{ tournament_id: tournamentId, wallet_address: walletAddress, amount: fee },
				]);
			}

			const nextWaitlisted = await tournamentModel.getNextWaitlistedParticipant(tournamentId);
			let promotedParticipant = null;
			if (nextWaitlisted) {
				const promotedWallet = nextWaitlisted.wallet_address || nextWaitlisted.walletAddress;
				promotedParticipant = await tournamentModel.updateParticipantStatus(
					tournamentId,
					promotedWallet,
					"active",
				);

				if (io && typeof io.to === "function") {
					io.to(`tournament:${tournamentId}`).emit("tournament:waitlist_promoted", {
						tournamentId,
						walletAddress: promotedWallet,
					});
				}
				if (typeof notificationService.sendDiscordAnnouncement === "function" && process.env.DISCORD_WEBHOOK_URL) {
					notificationService
						.sendDiscordAnnouncement(process.env.DISCORD_WEBHOOK_URL, {
							title: `Waitlist Promotion: ${tournament.name || tournamentId}`,
							description: `Player ${promotedWallet} has been promoted from the waitlist to active.`,
						})
						.catch(() => {});
				}
			}

			return { withdrawn: true, promotedParticipant };
		});
	}

	/**
	 * Cancels a tournament that has not started and refunds every buy-in.
	 *
	 * Idempotent: each participant has a ledger row (pending -> processing ->
	 * refunded | failed) that is claimed atomically before payment, so calling
	 * this again on a cancelled tournament only retries failed/pending refunds
	 * and never pays anyone twice.
	 *
	 * @param {string} tournamentId
	 * @param {string} reason
	 * @param {{io?: object, batchSize?: number}} [options]
	 */
	async cancelTournament(tournamentId, reason, { io = null, batchSize = REFUND_BATCH_SIZE } = {}) {
		const tournament = await tournamentModel.getTournament(tournamentId);
		if (!tournament) throw new Error("Tournament not found");
		if (!["draft", "open", "registering", "cancelled"].includes(tournament.status)) {
			throw new Error("Only tournaments that have not started can be cancelled");
		}

		const participants = (await tournamentModel.getParticipants(tournamentId)) || [];
		const fee = Number(tournament.entry_fee ?? tournament.entryFee ?? 0);
		const wallets = [...new Set(participants.map((p) => p.wallet_address || p.walletAddress).filter(Boolean))];

		if (fee > 0) {
			await tournamentModel.ensureRefundEntries(
				wallets.map((wallet) => ({ tournament_id: tournamentId, wallet_address: wallet, amount: fee })),
			);
		}

		if (tournament.status !== "cancelled") {
			await tournamentModel.updateTournamentStatus(tournamentId, "cancelled", {
				cancellation_reason: reason || null,
			});
		}

		if (fee > 0) {
			const ledger = await tournamentModel.listRefundEntries(tournamentId);
			const claimed = [];
			for (const entry of ledger) {
				if (!["pending", "failed"].includes(entry.status)) continue;
				const row = await tournamentModel.claimRefundEntry(tournamentId, entry.wallet_address);
				if (row) claimed.push(row);
			}
			const results = await escrowService.refundTournamentBatch(tournamentId, claimed, { batchSize });
			for (const result of results) {
				try {
					await tournamentModel.markRefundResult(tournamentId, result.wallet_address, {
						txHash: result.hash,
						error: result.ok ? null : result.error,
					});
				} catch (err) {
					logger.error(`Failed to record refund result for ${result.wallet_address}: ${err.message}`);
				}
			}
		}

		const finalLedger = fee > 0 ? await tournamentModel.listRefundEntries(tournamentId) : [];
		const count = (status) => finalLedger.filter((e) => e.status === status).length;
		const summary = {
			tournamentId,
			status: "cancelled",
			reason: reason || null,
			refunded: count("refunded"),
			failed: count("failed"),
			pending: count("pending"),
			inFlight: count("processing"),
			entries: finalLedger,
		};
		broadcastTournamentEvent(io, tournamentId, "tournament:cancelled", {
			reason: reason || null,
			refunded: summary.refunded,
			failed: summary.failed,
		});
		return summary;
	}

	async cancelTour9yMnTm4NSzvG9rrwjM2ec8xZgh1cafXH8(tournamentId, reason, options) {
		return this.cancelTournament(tournamentId, reason, options);
	}

	/**
	 * Seeds participants by sorting descending by Elo rating.
	 * Assigns a 1-based seed rank to each participant.
	 *
	 * @param {Array<object>} participants - Array of participant objects
	 * @returns {Array<object>} Seeded participants
	 */
	seedPlayers(participants = []) {
		if (!Array.isArray(participants)) return [];

		const normalized = participants.map((p) => {
			const address = p.wallet_address || p.walletAddress || p.address || p.player_address || "";
			const elo = Number(p.elo ?? p.rating ?? 1200);
			return {
				...p,
				wallet_address: address,
				elo: isNaN(elo) ? 1200 : elo,
			};
		});

		// Sort descending by Elo rating. Fall back to deterministic wallet address sort on tie.
		normalized.sort((a, b) => {
			if (b.elo !== a.elo) return b.elo - a.elo;
			return a.wallet_address.localeCompare(b.wallet_address);
		});

		return normalized.map((player, index) => ({
			...player,
			seed: index + 1,
		}));
	}

	/**
	 * Computes the canonical single-elimination seed sequence for a given bracket size.
	 * Guarantees that Seed 1 and Seed 2 are placed at opposite poles and meet only in the Finals.
	 *
	 * Example for size 4: [1, 4, 2, 3]
	 * Example for size 8: [1, 8, 4, 5, 2, 7, 3, 6]
	 *
	 * @param {number} bracketSize - Power of 2 (e.g., 2, 4, 8, 16, 32)
	 * @returns {Array<number>} Canonical sequence of seeds
	 */
	generateCanonicalBracketSeedOrder(bracketSize) {
		if (bracketSize < 2) return [1];

		let order = [1, 2];
		while (order.length < bracketSize) {
			const nextOrder = [];
			const currentSize = order.length * 2;
			for (const seed of order) {
				nextOrder.push(seed);
				nextOrder.push(currentSize + 1 - seed);
			}
			order = nextOrder;
		}

		return order;
	}

	/**
	 * Generates a full single-elimination tournament bracket from participants.
	 * Handles participant counts of 4, 8, 16, 32, as well as byes for non-powers of 2.
	 * Persists nodes to bracket_matches and advances byes automatically.
	 *
	 * @param {string} tournamentId
	 * @param {Array<object>} players
	 * @returns {Promise<Array<object>>} Generated bracket matches
	 */
	async generateSingleEliminationBracket(tournamentId, players = []) {
		const seeded = this.seedPlayers(players);
		if (seeded.length < 2) {
			throw new Error("A tournament bracket requires at least 2 participants");
		}

		const numRounds = Math.ceil(Math.log2(seeded.length));
		const bracketSize = Math.pow(2, numRounds);
		const seedOrder = this.generateCanonicalBracketSeedOrder(bracketSize);

		// Map seed number to player object
		const playerBySeed = new Map();
		for (const p of seeded) {
			playerBySeed.set(p.seed, p);
		}

		const matchesToCreate = [];

		// Round 1 pairings
		const numRound1Matches = bracketSize / 2;
		for (let m = 1; m <= numRound1Matches; m++) {
			const seed1 = seedOrder[(m - 1) * 2];
			const seed2 = seedOrder[(m - 1) * 2 + 1];

			const p1 = playerBySeed.get(seed1);
			const p2 = playerBySeed.get(seed2);

			let playerOne = p1 ? p1.wallet_address : null;
			let playerTwo = p2 ? p2.wallet_address : null;
			let winner = null;
			let status = "pending";

			if (p1 && !p2) {
				// Player 1 has a bye
				status = "bye";
				winner = playerOne;
			} else if (!p1 && p2) {
				// Player 2 has a bye
				status = "bye";
				winner = playerTwo;
			} else if (p1 && p2) {
				status = "ready";
			}

			matchesToCreate.push({
				tournament_id: tournamentId,
				round: 1,
				match_number: m,
				player_one: playerOne,
				player_two: playerTwo,
				winner,
				status,
				game_code: null,
			});
		}

		// Subsequent empty round nodes (Round 2 up to championship)
		for (let r = 2; r <= numRounds; r++) {
			const matchesInRound = Math.pow(2, numRounds - r);
			for (let m = 1; m <= matchesInRound; m++) {
				matchesToCreate.push({
					tournament_id: tournamentId,
					round: r,
					match_number: m,
					player_one: null,
					player_two: null,
					winner: null,
					status: "pending",
					game_code: null,
				});
			}
		}

		// Persist bracket matches
		const createdMatches = await tournamentModel.createBracketMatches(matchesToCreate);

		// Auto-advance any Round 1 matches that have byes
		const byeMatches = createdMatches.filter((m) => m.round === 1 && m.status === "bye" && m.winner);
		for (const byeMatch of byeMatches) {
			await this.advanceMatchWinner(tournamentId, byeMatch.id, byeMatch.winner);
		}

		// Transition tournament status to in_progress
		try {
			await tournamentModel.updateTournamentStatus(tournamentId, "in_progress");
		} catch (err) {
			logger.warn("[TournamentService] Failed to update tournament status to in_progress:", err.message);
		}

		return await tournamentModel.getBracketMatches(tournamentId);
	}

	/**
	 * Convenience alias for generateSingleEliminationBracket.
	 */
	async generateBracket(tournamentId, players) {
		return this.generateSingleEliminationBracket(tournamentId, players);
	}

	/**
	 * Advances the winner of a match to the downstream bracket slot in round + 1.
	 * When both players of a next-round match are determined, automatically instantiates a game room.
	 * If the championship (final round) match concludes, marks tournament completed and triggers on-chain escrow payout.
	 *
	 * @param {string} tournamentId
	 * @param {string} matchId
	 * @param {string} winnerAddress
	 * @returns {Promise<object>} Advancement result
	 */
	async advanceMatchWinner(tournamentId, matchId, winnerAddress) {
		const { executeWithRetry } = require("../database/transactionRetry");

		return executeWithRetry(
			async () => {
				const match = await tournamentModel.getMatchById(matchId);
				if (!match) throw new Error(`Match not found: ${matchId}`);

				// Set match winner and mark completed if not already
				if (match.status !== "completed" && match.status !== "bye") {
					await tournamentModel.setMatchWinner(matchId, winnerAddress);
				}

				// Find downstream next-round match
				const nextMatch = await tournamentModel.getNextRoundMatch(tournamentId, matchId);

				if (nextMatch) {
					// In single elimination, match M in round R feeds into match ceil(M/2) in round R+1
					// Odd match numbers take player_one, even match numbers take player_two
					const targetSlot = match.match_number % 2 === 1 ? "player_one" : "player_two";
					const updatedNextMatch = await tournamentModel.assignPlayerToMatch(
						nextMatch.id,
						winnerAddress,
						targetSlot,
					);

					let gameCode = null;

					// If both opponents are now set, automatically instantiate game room
					if (updatedNextMatch.player_one && updatedNextMatch.player_two) {
						try {
							const game = await gameModel.createGame(
								"chess",
								null,
								updatedNextMatch.player_one,
								600,
							);
							if (game && game.game_code) {
								gameCode = game.game_code;
								await gameModel.joinGame(gameCode, "black", updatedNextMatch.player_two);
								await tournamentModel.linkGameToMatch(nextMatch.id, gameCode);
							}
						} catch (err) {
							logger.error(`[TournamentService] Error instantiating game for match ${nextMatch.id}:`, {
								error: err.message,
							});
						}
					}

					return {
						completedMatchId: matchId,
						winner: winnerAddress,
						nextMatch: updatedNextMatch,
						gameCode,
						isChampionship: false,
					};
				}

				// No next match => This was the Championship / Finals!
				try {
					await tournamentModel.updateTournamentStatus(tournamentId, "completed");
				} catch (err) {
					logger.warn("[TournamentService] Failed to set tournament completed status:", err.message);
				}

				// Trigger on-chain payout distribution via escrowService
				let escrowTx = null;
				try {
					if (escrowService && typeof escrowService.completeTournament === "function") {
						escrowTx = await escrowService.completeTournament(tournamentId, [winnerAddress], [10000]);
					}
				} catch (err) {
					logger.error(`[TournamentService] On-chain tournament payout error for ${tournamentId}:`, {
						error: err.message,
					});
				}

				try {
					const leaderboardService = require("./leaderboardService");
					if (leaderboardService && typeof leaderboardService.invalidateLeaderboardCache === "function") {
						await leaderboardService.invalidateLeaderboardCache();
					}
				} catch (err) {
					logger.warn("[TournamentService] Failed to invalidate leaderboard cache:", err.message);
				}

				return {
					completedMatchId: matchId,
					winner: winnerAddress,
					isChampionship: true,
					escrowTx,
				};
			},
			{ context: `advance-match-winner-${tournamentId}-${matchId}` }
		);
	}

	/**
	 * Convenience alias for advanceMatchWinner.
	 */
	async advanceRound(tournamentId, completedMatchId, winnerAddress) {
		return this.advanceMatchWinner(tournamentId, completedMatchId, winnerAddress);
	}

	/**
	 * Checks whether all matches in a given tournament round have completed or bye status.
	 *
	 * @param {string} tournamentId
	 * @param {number} roundNumber
	 * @returns {Promise<boolean>}
	 */
	async checkRoundCompletion(tournamentId, roundNumber) {
		const matches = await tournamentModel.getBracketMatches(tournamentId);
		const roundMatches = matches.filter((m) => m.round === roundNumber);

		if (roundMatches.length === 0) return false;

		return roundMatches.every((m) => m.status === "completed" || m.status === "bye");
	}

	/**
	 * Generate the next Swiss round without repeating an opponent. Players are
	 * ordered by score, then rating, then wallet address for deterministic ties.
	 * A colour preference is chosen from each player's previous colour balance.
	 * The lowest-ranked player who has not received a bye gets the odd-player bye.
	 */
	async generateSwissRoundPairings(tournamentId, roundNumber) {
		if (!Number.isInteger(roundNumber) || roundNumber < 1) {
			throw new Error("roundNumber must be a positive integer");
		}
		const [participants, matches] = await Promise.all([
			tournamentModel.getParticipants(tournamentId),
			tournamentModel.getBracketMatches(tournamentId),
		]);
		return pairSwissRound(participants || [], matches || [], roundNumber);
	}

	/**
	 * Schedules a round-robin tournament where every participant plays every other participant once.
	 * All rounds are stored up front in bracket_matches. Round 1 is ready to play and later rounds
	 * stay pending until advanceRoundRobinRound activates them. Byes are stored as `bye` matches.
	 *
	 * @param {string} tournamentId
	 * @param {Array<object>} players - Participants with wallet_address and optional elo (used for seeding).
	 * @param {{ io?: object }} [options] - Socket.IO server used to emit bracket_generated.
	 * @returns {Promise<{ totalRounds: number, matches: Array<object> }>}
	 */
	async generateRoundRobinSchedule(tournamentId, players = [], { io = null } = {}) {
		const seeded = this.seedPlayers(players);
		const schedule = buildRoundRobinSchedule(seeded.map((p) => p.wallet_address));

		const rows = [];
		for (const round of schedule) {
			const status = round.round === 1 ? "ready" : "pending";
			round.games.forEach((game, index) => {
				rows.push({
					tournament_id: tournamentId,
					round: round.round,
					match_number: index + 1,
					player_one: game.white,
					player_two: game.black,
					winner: null,
					status,
					game_code: null,
				});
			});
			if (round.bye) {
				rows.push({
					tournament_id: tournamentId,
					round: round.round,
					match_number: round.games.length + 1,
					player_one: round.bye,
					player_two: null,
					winner: round.bye,
					status: "bye",
					game_code: null,
				});
			}
		}

		const matches = await tournamentModel.createBracketMatches(rows);

		try {
			await tournamentModel.updateTournamentStatus(tournamentId, "in_progress");
		} catch (err) {
			logger.warn("[TournamentService] Failed to update tournament status to in_progress:", err.message);
		}

		emitBracketGenerated(io, tournamentId, {
			format: "round_robin",
			totalRounds: schedule.length,
			matchCount: rows.length,
		});

		return { totalRounds: schedule.length, matches: matches || [] };
	}

	/**
	 * Moves a round-robin tournament on once the current round is finished.
	 * The current round is the lowest-numbered round with an unfinished match. If its matches are
	 * still pending they are activated (`ready`) and `tournament:round_started` is emitted.
	 *
	 * @param {string} tournamentId
	 * @param {{ io?: object }} [options] - Socket.IO server used to emit round events.
	 * @returns {Promise<{ status: "round_started"|"in_progress"|"completed", round: number|null, activatedMatchIds: Array<string> }>}
	 */
	async advanceRoundRobinRound(tournamentId, { io = null } = {}) {
		const matches = (await tournamentModel.getBracketMatches(tournamentId)) || [];
		const unfinished = matches.filter((m) => m.status !== "completed" && m.status !== "bye");

		if (unfinished.length === 0) {
			return { status: "completed", round: null, activatedMatchIds: [] };
		}

		const round = Math.min(...unfinished.map((m) => m.round));
		const toActivate = unfinished.filter((m) => m.round === round && m.status === "pending");
		if (toActivate.length === 0) {
			return { status: "in_progress", round, activatedMatchIds: [] };
		}

		const activatedMatchIds = toActivate.map((m) => m.id);
		await Promise.all(activatedMatchIds.map((id) => tournamentModel.updateBracketMatchStatus(id, "ready")));
		broadcastTournamentEvent(io, tournamentId, "tournament:round_started", { round, matchIds: activatedMatchIds });

		return { status: "round_started", round, activatedMatchIds };
	}

	/**
	 * Build hierarchical round-by-round bracket tree for tournament visualization.
	 * @param {string} tournamentId
	 * @returns {Promise<object>} { totalRounds, rounds }
	 */
	async getBracketTree(tournamentId) {
		const [matches, participants] = await Promise.all([
			tournamentModel.getBracketMatches(tournamentId),
			tournamentModel.getParticipants(tournamentId),
		]);

		const participantMap = new Map();
		for (const p of participants || []) {
			const addr = p.wallet_address || p.walletAddress || p.address;
			participantMap.set(addr, {
				walletAddress: addr,
				username: p.username || null,
				rating: p.rating ?? p.elo ?? null,
				seed: p.seed ?? null,
			});
		}

		const roundsMap = new Map();
		for (const m of matches || []) {
			const roundNum = m.round;
			if (!roundsMap.has(roundNum)) {
				roundsMap.set(roundNum, []);
			}
			roundsMap.get(roundNum).push({
				id: m.id,
				matchNumber: m.match_number ?? m.match_order,
				round: m.round,
				status: m.status,
				gameCode: m.game_code || null,
				winner: m.winner || null,
				playerOne: m.player_one || m.player1_address ? (participantMap.get(m.player_one || m.player1_address) || { walletAddress: m.player_one || m.player1_address, username: null, rating: null, seed: null }) : null,
				playerTwo: m.player_two || m.player2_address ? (participantMap.get(m.player_two || m.player2_address) || { walletAddress: m.player_two || m.player2_address, username: null, rating: null, seed: null }) : null,
			});
		}

		const totalRounds = roundsMap.size;
		const sortedRoundNums = Array.from(roundsMap.keys()).sort((a, b) => a - b);
		const rounds = sortedRoundNums.map((roundNum) => {
			let name = `Round ${roundNum}`;
			if (roundNum === totalRounds) {
				name = "Final";
			} else if (roundNum === totalRounds - 1 && totalRounds > 1) {
				name = "Semi-Final";
			}
			return {
				round: roundNum,
				name,
				matches: roundsMap.get(roundNum),
			};
		});

		return { totalRounds, rounds };
	}

	/**
	 * Formats and escapes a string/number as an RFC 4180 CSV cell.
	 *
	 * @param {*} value
	 * @returns {string}
	 */
	formatCsvCell(value) {
		if (value === null || value === undefined) return "";
		let text = String(value);
		if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
		return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
	}

	/**
	 * Generates an RFC 4180 compliant CSV export for tournament match telemetry and player rankings.
	 * Headers: Rank,Wallet,Wins,Losses,Draws,Points,PrizeXLM
	 *
	 * @param {string} tournamentId
	 * @returns {Promise<string>}
	 */
	async generateTournamentCsv(tournamentId) {
		const [participants, matches, tournament] = await Promise.all([
			tournamentModel.getParticipants(tournamentId),
			tournamentModel.getBracketMatches(tournamentId),
			typeof tournamentModel.getTournamentById === "function"
				? tournamentModel.getTournamentById(tournamentId)
				: tournamentModel.getTournament(tournamentId),
		]);

		const stats = new Map();
		for (const p of participants || []) {
			const wallet = p.wallet_address || p.walletAddress || p.address || "";
			stats.set(wallet, {
				wallet,
				wins: Number(p.wins ?? 0),
				losses: Number(p.losses ?? 0),
				draws: Number(p.draws ?? 0),
				points: Number(p.points ?? p.score ?? 0),
				prizeXLM: Number(p.prize_xlm ?? p.prizeXlm ?? p.prize_amount ?? 0),
				tieBreak: Number(p.tie_break ?? p.tiebreak ?? p.buchholz ?? p.seed_number ?? p.seed ?? 0),
			});
		}

		// Calculate stats from matches if participants don't have explicit wins/losses tracked
		const hasExplicitMatchCounts = (participants || []).some(
			(p) => p.wins !== undefined || p.losses !== undefined || p.draws !== undefined
		);

		if (!hasExplicitMatchCounts && (matches || []).length > 0) {
			for (const m of matches) {
				if (m.status !== "completed" && m.status !== "bye") continue;
				const p1 = m.player_one || m.player_white || m.player1_address;
				const p2 = m.player_two || m.player_black || m.player2_address;
				const winner = m.winner || m.winner_address;

				if (m.status === "bye") {
					if (winner && stats.has(winner)) {
						stats.get(winner).wins += 1;
						stats.get(winner).points += 1;
					}
					continue;
				}

				if (winner) {
					if (stats.has(winner)) {
						stats.get(winner).wins += 1;
						stats.get(winner).points += 1;
					}
					const loser = winner === p1 ? p2 : p1;
					if (loser && stats.has(loser)) {
						stats.get(loser).losses += 1;
					}
				} else if (m.is_draw || m.draw) {
					if (p1 && stats.has(p1)) {
						stats.get(p1).draws += 1;
						stats.get(p1).points += 0.5;
					}
					if (p2 && stats.has(p2)) {
						stats.get(p2).draws += 1;
						stats.get(p2).points += 0.5;
					}
				}
			}
		}

		// If tournament has winner_address and prize_pool, assign prize if prizeXLM is 0
		if (tournament && tournament.winner_address && stats.has(tournament.winner_address)) {
			const winnerEntry = stats.get(tournament.winner_address);
			if (winnerEntry.prizeXLM === 0 && Number(tournament.prize_pool || tournament.prizePool || 0) > 0) {
				winnerEntry.prizeXLM = Number(tournament.prize_pool || tournament.prizePool);
			}
		}

		const standings = Array.from(stats.values()).sort((a, b) => {
			if (b.points !== a.points) return b.points - a.points;
			if (b.wins !== a.wins) return b.wins - a.wins;
			if (a.losses !== b.losses) return a.losses - b.losses;
			if (b.tieBreak !== a.tieBreak) return b.tieBreak - a.tieBreak;
			return a.wallet.localeCompare(b.wallet);
		});

		const headers = ["Rank", "Wallet", "Wins", "Losses", "Draws", "Points", "PrizeXLM"];
		const rows = [headers.join(",")];

		standings.forEach((player, index) => {
			const rank = index + 1;
			const row = [
				this.formatCsvCell(rank),
				this.formatCsvCell(player.wallet),
				this.formatCsvCell(player.wins),
				this.formatCsvCell(player.losses),
				this.formatCsvCell(player.draws),
				this.formatCsvCell(player.points),
				this.formatCsvCell(player.prizeXLM),
			];
			rows.push(row.join(","));
		});

		return rows.join("\n");
	}

	/**
	 * Fetches participants and matches for a tournament and returns FIDE-ranked standings
	 * with Buchholz, Buchholz Cut 1, Sonneborn-Berger, Direct Encounter, and Cumulative Wins.
	 *
	 * @param {string} tournamentId
	 * @returns {Promise<Array<object>>}
	 */
	async getTournamentStandings(tournamentId) {
		const [participants, matches] = await Promise.all([
			tournamentModel.getParticipants(tournamentId),
			tournamentModel.getBracketMatches(tournamentId),
		]);
		return rankTournamentStandings(participants || [], matches || []);
	}
}

/** Stands in for the missing opponent when a round-robin field has an odd number of players. */
const ROUND_ROBIN_BYE = null;

/**
 * Builds a complete round-robin schedule with the circle (polygon) method. Every pair of
 * participants meets exactly once. For an odd field a dummy slot is added, so each round has one
 * real bye and every player receives exactly one bye over the whole schedule.
 *
 * Colours: in each game the player with fewer whites so far gets white. A tie goes to the
 * participant nearer the top of the rotation, which keeps the result deterministic.
 *
 * @param {Array<string>} walletAddresses - Unique, non-empty addresses in seed order.
 * @returns {Array<{ round: number, games: Array<{ white: string, black: string }>, bye: string|null }>}
 */
function buildRoundRobinSchedule(walletAddresses) {
	if (!Array.isArray(walletAddresses) || walletAddresses.length < 2) {
		throw new Error("A round-robin schedule requires at least 2 participants");
	}
	if (new Set(walletAddresses).size !== walletAddresses.length || walletAddresses.some((w) => !w)) {
		throw new Error("Round-robin participants must be unique, non-empty wallet addresses");
	}

	const slots = [...walletAddresses];
	if (slots.length % 2 === 1) slots.push(ROUND_ROBIN_BYE);
	const n = slots.length;
	const half = n / 2;
	// Whites minus blacks so far, per participant.
	const colourBalance = new Map(walletAddresses.map((w) => [w, 0]));

	const rounds = [];
	for (let r = 0; r < n - 1; r += 1) {
		const games = [];
		let bye = null;
		for (let i = 0; i < half; i += 1) {
			const a = slots[i];
			const b = slots[n - 1 - i];
			if (a === ROUND_ROBIN_BYE || b === ROUND_ROBIN_BYE) {
				bye = a === ROUND_ROBIN_BYE ? b : a;
				continue;
			}
			const aIsWhite = colourBalance.get(a) <= colourBalance.get(b);
			const white = aIsWhite ? a : b;
			const black = aIsWhite ? b : a;
			colourBalance.set(white, colourBalance.get(white) + 1);
			colourBalance.set(black, colourBalance.get(black) - 1);
			games.push({ white, black });
		}
		rounds.push({ round: r + 1, games, bye });
		// Keep slots[0] fixed and rotate the rest one place clockwise.
		slots.splice(1, 0, slots.pop());
	}
	return rounds;
}

function pairSwissRound(players, previousMatches, roundNumber) {
	const history = new Map();
	const colours = new Map();
	for (const match of previousMatches) {
		const a = match.player_one || match.player1_address;
		const b = match.player_two || match.player2_address;
		if (a && b) {
			if (!history.has(a)) history.set(a, new Set());
			if (!history.has(b)) history.set(b, new Set());
			history.get(a).add(b);
			history.get(b).add(a);
		}
		if (match.player_white) colours.set(match.player_white, (colours.get(match.player_white) || 0) + 1);
		if (match.player_black) colours.set(match.player_black, (colours.get(match.player_black) || 0) - 1);
	}
	const ranked = players.filter((p) => p && (p.wallet_address || p.walletAddress))
		.map((p) => ({ ...p, wallet_address: p.wallet_address || p.walletAddress, score: Number(p.score || 0), elo: Number(p.elo || p.rating || 1200) }))
		.sort((a, b) => b.score - a.score || b.elo - a.elo || a.wallet_address.localeCompare(b.wallet_address));
	const pairings = [];
	let bye = null;
	if (ranked.length % 2 === 1) {
		for (let i = ranked.length - 1; i >= 0; i -= 1) {
			const candidate = ranked[i];
			const hasBye = previousMatches.some((m) => m.status === "bye" && (m.winner || m.player_one || m.player_two) === candidate.wallet_address);
			if (!hasBye) { bye = { walletAddress: candidate.wallet_address, round: roundNumber, status: "bye" }; ranked.splice(i, 1); break; }
		}
	}
	while (ranked.length) {
		const player = ranked.shift();
		const opponentIndex = ranked.findIndex((candidate) => !(history.get(player.wallet_address) || new Set()).has(candidate.wallet_address));
		if (opponentIndex === -1) throw new Error(`Unable to find a non-rematch opponent for ${player.wallet_address}`);
		const opponent = ranked.splice(opponentIndex, 1)[0];
		const playerBalance = colours.get(player.wallet_address) || 0;
		const opponentBalance = colours.get(opponent.wallet_address) || 0;
		const white = playerBalance <= opponentBalance ? player.wallet_address : opponent.wallet_address;
		const black = white === player.wallet_address ? opponent.wallet_address : player.wallet_address;
		pairings.push({ round: roundNumber, player_one: white, player_two: black, player_white: white, player_black: black, status: "ready" });
	}
	return { round: roundNumber, pairings, bye };
}

function getPlayerAddress(player) {
	if (!player) return "";
	return player.wallet_address || player.walletAddress || player.address || player.player_address || "";
}

function extractMatchPlayers(match) {
	if (!match) return { p1: null, p2: null };
	const p1 = match.player_one || match.player1_address || match.player_white || match.white || null;
	const p2 = match.player_two || match.player2_address || match.player_black || match.black || null;
	return { p1, p2 };
}

function isMatchDraw(match, winner) {
	if (winner) return false;
	return Boolean(
		match.is_draw ||
		match.isDraw ||
		match.draw ||
		match.result === "draw" ||
		match.status === "completed"
	);
}

function isMatchCompleted(match) {
	if (!match) return false;
	if (match.status === "bye") return false;
	if (match.status && match.status !== "completed") return false;
	const winner = match.winner || match.winner_address || null;
	return Boolean(winner || match.is_draw || match.isDraw || match.draw || match.result === "draw" || match.status === "completed");
}

/**
 * Resolves per-player points and win/draw/loss counts from explicit player fields
 * or by aggregating completed matches when not explicitly provided.
 *
 * @param {Array<object>} players
 * @param {Array<object>} matches
 * @returns {{ scoreMap: Map<string, number>, recordMap: Map<string, { wins: number, draws: number, losses: number }> }}
 */
function resolvePlayerScoresAndRecord(players = [], matches = []) {
	const scoreMap = new Map();
	const recordMap = new Map();
	const hasExplicitScore = new Map();
	const hasExplicitWins = new Map();

	for (const p of players || []) {
		const addr = getPlayerAddress(p);
		if (!addr) continue;
		const explicitScore = p.points !== undefined ? Number(p.points) : p.score !== undefined ? Number(p.score) : null;
		const explicitWins = p.wins !== undefined ? Number(p.wins) : p.cumulativeWins !== undefined ? Number(p.cumulativeWins) : null;
		hasExplicitScore.set(addr, explicitScore !== null && !Number.isNaN(explicitScore));
		hasExplicitWins.set(addr, explicitWins !== null && !Number.isNaN(explicitWins));
		scoreMap.set(addr, explicitScore !== null && !Number.isNaN(explicitScore) ? explicitScore : 0);
		recordMap.set(addr, {
			wins: explicitWins !== null && !Number.isNaN(explicitWins) ? explicitWins : 0,
			draws: p.draws !== undefined && !Number.isNaN(Number(p.draws)) ? Number(p.draws) : 0,
			losses: p.losses !== undefined && !Number.isNaN(Number(p.losses)) ? Number(p.losses) : 0,
		});
	}

	for (const m of matches || []) {
		if (!m) continue;
		if (m.status === "bye") {
			const byeWinner = m.winner || m.winner_address || m.player_one || m.player1_address || m.white;
			if (byeWinner && scoreMap.has(byeWinner)) {
				if (!hasExplicitScore.get(byeWinner)) {
					scoreMap.set(byeWinner, scoreMap.get(byeWinner) + 1);
				}
				if (!hasExplicitWins.get(byeWinner)) {
					recordMap.get(byeWinner).wins += 1;
				}
			}
			continue;
		}
		if (!isMatchCompleted(m)) continue;

		const { p1, p2 } = extractMatchPlayers(m);
		if (!p1 || !p2) continue;

		const winner = m.winner || m.winner_address || null;
		const draw = isMatchDraw(m, winner);

		if (winner === p1) {
			if (scoreMap.has(p1)) {
				if (!hasExplicitScore.get(p1)) scoreMap.set(p1, scoreMap.get(p1) + 1);
				if (!hasExplicitWins.get(p1)) recordMap.get(p1).wins += 1;
			}
			if (recordMap.has(p2) && !hasExplicitWins.get(p2)) {
				recordMap.get(p2).losses += 1;
			}
		} else if (winner === p2) {
			if (scoreMap.has(p2)) {
				if (!hasExplicitScore.get(p2)) scoreMap.set(p2, scoreMap.get(p2) + 1);
				if (!hasExplicitWins.get(p2)) recordMap.get(p2).wins += 1;
			}
			if (recordMap.has(p1) && !hasExplicitWins.get(p1)) {
				recordMap.get(p1).losses += 1;
			}
		} else if (draw) {
			if (scoreMap.has(p1)) {
				if (!hasExplicitScore.get(p1)) scoreMap.set(p1, scoreMap.get(p1) + 0.5);
				if (!hasExplicitWins.get(p1)) recordMap.get(p1).draws += 1;
			}
			if (scoreMap.has(p2)) {
				if (!hasExplicitScore.get(p2)) scoreMap.set(p2, scoreMap.get(p2) + 0.5);
				if (!hasExplicitWins.get(p2)) recordMap.get(p2).draws += 1;
			}
		}
	}

	return { scoreMap, recordMap };
}

/**
 * Calculates Buchholz tiebreak score for each player:
 * The sum of the final scores of each of the opponents that player faced.
 *
 * @param {Array<object>} players - Array of { wallet_address, score, ... }
 * @param {Array<object>} matches - Array of completed matches
 * @param {object} options - Optional { cut1: boolean, median: boolean }
 * @returns {Map<string, number>} Map of wallet_address -> buchholz score
 */
function calculateBuchholz(players = [], matches = [], options = {}) {
	const { scoreMap } = resolvePlayerScoresAndRecord(players, matches);

	const opponentsMap = new Map();
	for (const p of players || []) {
		const addr = getPlayerAddress(p);
		if (addr) opponentsMap.set(addr, []);
	}

	for (const m of matches || []) {
		if (!isMatchCompleted(m)) continue;
		const { p1, p2 } = extractMatchPlayers(m);
		if (p1 && p2 && opponentsMap.has(p1) && opponentsMap.has(p2)) {
			opponentsMap.get(p1).push(p2);
			opponentsMap.get(p2).push(p1);
		}
	}

	const buchholzMap = new Map();
	for (const [addr, opps] of opponentsMap.entries()) {
		let oppScores = opps.map((oppAddr) => scoreMap.get(oppAddr) || 0);
		if (options.cut1) {
			if (oppScores.length <= 1) {
				oppScores = [];
			} else {
				oppScores.sort((a, b) => a - b);
				oppScores = oppScores.slice(1);
			}
		} else if (options.median && oppScores.length > 2) {
			oppScores.sort((a, b) => a - b);
			oppScores = oppScores.slice(1, -1);
		}
		const sum = oppScores.reduce((acc, s) => acc + s, 0);
		buchholzMap.set(addr, sum);
	}

	return buchholzMap;
}

/**
 * Calculates Buchholz Cut 1 tiebreak score for each player:
 * Sum of opponents' scores excluding the lowest-scoring opponent.
 *
 * @param {Array<object>} players
 * @param {Array<object>} matches
 * @returns {Map<string, number>}
 */
function calculateBuchholzCut1(players = [], matches = []) {
	return calculateBuchholz(players, matches, { cut1: true });
}

/**
 * Calculates Sonneborn-Berger tiebreak score for each player:
 * Sum of the scores of opponents defeated + half the scores of opponents drawn against.
 *
 * @param {Array<object>} players - Array of { wallet_address, score, ... }
 * @param {Array<object>} matches - Array of completed matches
 * @returns {Map<string, number>} Map of wallet_address -> sonneborn-berger score
 */
function calculateSonnebornBerger(players = [], matches = []) {
	const { scoreMap } = resolvePlayerScoresAndRecord(players, matches);

	const sbMap = new Map();
	for (const p of players || []) {
		const addr = getPlayerAddress(p);
		if (addr) sbMap.set(addr, 0);
	}

	for (const m of matches || []) {
		if (!isMatchCompleted(m)) continue;
		const { p1, p2 } = extractMatchPlayers(m);
		if (!p1 || !p2 || !sbMap.has(p1) || !sbMap.has(p2)) continue;

		const winner = m.winner || m.winner_address || null;
		const draw = isMatchDraw(m, winner);

		if (winner === p1) {
			sbMap.set(p1, sbMap.get(p1) + (scoreMap.get(p2) || 0));
		} else if (winner === p2) {
			sbMap.set(p2, sbMap.get(p2) + (scoreMap.get(p1) || 0));
		} else if (draw) {
			sbMap.set(p1, sbMap.get(p1) + 0.5 * (scoreMap.get(p2) || 0));
			sbMap.set(p2, sbMap.get(p2) + 0.5 * (scoreMap.get(p1) || 0));
		}
	}

	return sbMap;
}

/**
 * Compares two tied players by their direct head-to-head encounter(s).
 * Returns a positive number if playerA outperformed playerB, negative if playerB
 * outperformed playerA, and 0 if they did not meet or drew.
 *
 * @param {string} playerA
 * @param {string} playerB
 * @param {Array<object>} matches
 * @returns {number}
 */
function compareDirectEncounter(playerA, playerB, matches = []) {
	if (!playerA || !playerB || playerA === playerB) return 0;

	let scoreA = 0;
	let scoreB = 0;

	for (const m of matches || []) {
		if (!isMatchCompleted(m)) continue;
		const { p1, p2 } = extractMatchPlayers(m);
		const isDirect = (p1 === playerA && p2 === playerB) || (p1 === playerB && p2 === playerA);
		if (!isDirect) continue;

		const winner = m.winner || m.winner_address || null;
		const draw = isMatchDraw(m, winner);

		if (winner === playerA) {
			scoreA += 1;
		} else if (winner === playerB) {
			scoreB += 1;
		} else if (draw) {
			scoreA += 0.5;
			scoreB += 0.5;
		}
	}

	return scoreA - scoreB;
}

/**
 * Calculates all FIDE Swiss tiebreak coefficients for each participant.
 *
 * @param {Array<object>} players
 * @param {Array<object>} matches
 * @returns {Array<object>}
 */
function calculateSwissTiebreaks(players = [], matches = []) {
	const { scoreMap, recordMap } = resolvePlayerScoresAndRecord(players, matches);
	const buchholzMap = calculateBuchholz(players, matches);
	const buchholzCut1Map = calculateBuchholzCut1(players, matches);
	const sbMap = calculateSonnebornBerger(players, matches);

	return (players || []).map((p) => {
		const addr = getPlayerAddress(p);
		const points = scoreMap.get(addr) || 0;
		const record = recordMap.get(addr) || { wins: 0, draws: 0, losses: 0 };
		const buchholz = buchholzMap.get(addr) || 0;
		const buchholzCut1 = buchholzCut1Map.get(addr) || 0;
		const sonnebornBerger = sbMap.get(addr) || 0;

		return {
			...p,
			wallet_address: addr,
			points,
			score: points,
			wins: record.wins,
			draws: record.draws,
			losses: record.losses,
			cumulativeWins: record.wins,
			buchholz,
			buchholzCut1,
			sonnebornBerger,
		};
	});
}

/**
 * Ranks tournament standings using the FIDE Swiss tiebreak priority chain:
 * Points -> Buchholz Cut 1 -> Sonneborn-Berger -> Direct Encounter -> Cumulative Wins
 * (with full Buchholz, Elo, and wallet address as deterministic fallbacks).
 *
 * @param {Array<object>} players
 * @param {Array<object>} matches
 * @returns {Array<object>}
 */
function rankTournamentStandings(players = [], matches = []) {
	const enriched = calculateSwissTiebreaks(players, matches);

	enriched.sort((a, b) => {
		if (b.points !== a.points) return b.points - a.points;
		if (b.buchholzCut1 !== a.buchholzCut1) return b.buchholzCut1 - a.buchholzCut1;
		if (b.sonnebornBerger !== a.sonnebornBerger) return b.sonnebornBerger - a.sonnebornBerger;

		const direct = compareDirectEncounter(a.wallet_address, b.wallet_address, matches);
		if (direct !== 0) return -direct;

		if (b.cumulativeWins !== a.cumulativeWins) return b.cumulativeWins - a.cumulativeWins;
		if (b.buchholz !== a.buchholz) return b.buchholz - a.buchholz;

		const eloA = Number(a.elo ?? a.rating ?? 1200);
		const eloB = Number(b.elo ?? b.rating ?? 1200);
		if (eloB !== eloA) return eloB - eloA;

		return a.wallet_address.localeCompare(b.wallet_address);
	});

	return enriched.map((p, index) => ({
		...p,
		rank: index + 1,
	}));
}

/**
 * Calculates all Swiss-system tiebreak scores and returns ranked player standings.
 *
 * @param {Array<object>} players - Array of players
 * @param {Array<object>} matches - Array of all tournament matches
 * @returns {Array<object>} Ranked players with score, buchholz, buchholzCut1, and sonnebornBerger
 */
function calculateTiebreaks(players, matches) {
	return rankTournamentStandings(players, matches);
}

function broadcastTournamentEvent(io, tournamentId, eventName, payload) {
	if (!io) return;
	io.to(`tournament:${tournamentId}`).emit(eventName, {
		tournamentId,
		timestamp: new Date().toISOString(),
		...payload,
	});
}

function emitPlayerJoined(io, tournamentId, payload) {
	broadcastTournamentEvent(io, tournamentId, "tournament:player_joined", payload);
}

function emitBracketGenerated(io, tournamentId, payload) {
	broadcastTournamentEvent(io, tournamentId, "tournament:bracket_generated", payload);
}

function emitMatchReady(io, tournamentId, payload) {
	broadcastTournamentEvent(io, tournamentId, "tournament:match_ready", payload);
}

function emitMatchCompleted(io, tournamentId, payload) {
	broadcastTournamentEvent(io, tournamentId, "tournament:match_completed", payload);
}

function emitTournamentCompleted(io, tournamentId, payload) {
	broadcastTournamentEvent(io, tournamentId, "tournament:completed", payload);
}

const tournamentService = new TournamentService();
tournamentService.__pairSwissRoundForTest = pairSwissRound;
tournamentService.buildRoundRobinSchedule = buildRoundRobinSchedule;
tournamentService.calculateBuchholz = calculateBuchholz;
tournamentService.calculateBuchholzCut1 = calculateBuchholzCut1;
tournamentService.calculateSonnebornBerger = calculateSonnebornBerger;
tournamentService.compareDirectEncounter = compareDirectEncounter;
tournamentService.calculateSwissTiebreaks = calculateSwissTiebreaks;
tournamentService.rankTournamentStandings = rankTournamentStandings;
tournamentService.calculateTiebreaks = calculateTiebreaks;
tournamentService.broadcastTournamentEvent = broadcastTournamentEvent;
tournamentService.emitPlayerJoined = emitPlayerJoined;
tournamentService.emitBracketGenerated = emitBracketGenerated;
tournamentService.emitMatchReady = emitMatchReady;
tournamentService.emitMatchCompleted = emitMatchCompleted;
tournamentService.emitTournamentCompleted = emitTournamentCompleted;

module.exports = tournamentService;
module.exports.calculateBuchholz = calculateBuchholz;
module.exports.calculateBuchholzCut1 = calculateBuchholzCut1;
module.exports.calculateSonnebornBerger = calculateSonnebornBerger;
module.exports.compareDirectEncounter = compareDirectEncounter;
module.exports.calculateSwissTiebreaks = calculateSwissTiebreaks;
module.exports.rankTournamentStandings = rankTournamentStandings;
module.exports.calculateTiebreaks = calculateTiebreaks;
module.exports.broadcastTournamentEvent = broadcastTournamentEvent;
module.exports.emitPlayerJoined = emitPlayerJoined;
module.exports.emitBracketGenerated = emitBracketGenerated;
module.exports.emitMatchReady = emitMatchReady;
module.exports.emitMatchCompleted = emitMatchCompleted;
module.exports.emitTournamentCompleted = emitTournamentCompleted;
