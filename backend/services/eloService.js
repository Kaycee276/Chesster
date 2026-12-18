const supabase = require("../config/supabase");
const { executeWithRetry, OptimisticLockError } = require("../database/transactionRetry");

const DEFAULT_K_FACTOR = 20;
const MIN_RATING = 400;
const PROVISIONAL_RD_THRESHOLD = 110;
const GLICKO2_SCALE = 173.7178;
const GLICKO2_TAU = 0.5;
const GLICKO2_EPSILON = 0.000001;

/**
 * EloService — Elo rating calculation with provisional K-factor scaling.
 *
 * Formula:
 *   Expected score: EA = 1 / (1 + 10^((RB - RA) / 400))
 *   New rating:     RA' = RA + K * (SA - EA)
 *
 * Where:
 *   RA, RB = current ratings of players A and B
 *   SA     = actual score (1 = win, 0.5 = draw, 0 = loss)
 *   K      = K-factor scaled by experience (issue #668): 64 for fewer than 10 games,
 *            40 for 10-29 games, then 24, or 16 for ratings of 2100 and above
 */
class EloService {
	getKFactor(gamesPlayed, currentRating) {
		const games = Number(gamesPlayed ?? 0);
		const rating = Number(currentRating ?? 1200);
		if (!Number.isFinite(games)) return DEFAULT_K_FACTOR;
		if (games < 10) return 64;
		if (games < 30) return 40;
		if (rating >= 2100) return 16;
		return 24;
	}

	calculateG(ratingDeviation) {
		return 1 / Math.sqrt(1 + (3 * Math.pow(ratingDeviation / GLICKO2_SCALE, 2)) / Math.pow(Math.PI, 2));
	}

	calculateGlicko2Rating(player, opponent, actualScore, periodSeconds = 0) {
		const rating = Number(player.rating ?? 1500);
		const deviation = Math.min(350, Math.max(30, Number(player.ratingDeviation ?? player.rating_deviation ?? 350)));
		const volatility = Number(player.volatility ?? 0.06);
		const opponentRating = Number(opponent.rating ?? 1500);
		const opponentDeviation = Math.min(350, Math.max(30, Number(opponent.ratingDeviation ?? opponent.rating_deviation ?? 350)));
		const mu = (rating - 1500) / GLICKO2_SCALE;
		const opponentMu = (opponentRating - 1500) / GLICKO2_SCALE;
		const phi = deviation / GLICKO2_SCALE;
		const opponentPhi = opponentDeviation / GLICKO2_SCALE;
		const g = this.calculateG(opponentDeviation);
		const expected = 1 / (1 + Math.exp(-g * (mu - opponentMu)));
		const variance = 1 / (Math.pow(g, 2) * expected * (1 - expected));
		const improvement = variance * g * (actualScore - expected);
		const newVolatility = Math.max(0.01, Math.min(1, volatility));
		const prePeriodDeviation = Math.sqrt(Math.pow(phi, 2) + Math.pow(newVolatility, 2) * Math.max(0, periodSeconds / (14 * 24 * 60 * 60)));
		const newPhi = 1 / Math.sqrt(1 / Math.pow(prePeriodDeviation, 2) + 1 / variance);
		const newMu = mu + Math.pow(newPhi, 2) * g * (actualScore - expected);
		const newRd = Math.round(GLICKO2_SCALE * newPhi * 100) / 100;
		return {
			rating: Math.max(MIN_RATING, Math.round(1500 + GLICKO2_SCALE * newMu)),
			ratingDeviation: newRd,
			volatility: Math.round(newVolatility * 1000000) / 1000000,
			expectedScore: expected,
			variance,
			isProvisional: newRd > PROVISIONAL_RD_THRESHOLD,
		};
	}

	/**
	 * Determine whether a player (or RD value) is provisional (RD > 110).
	 * @param {number|object} playerOrRd
	 * @returns {boolean}
	 */
	isProvisional(playerOrRd) {
		const rd = typeof playerOrRd === "number"
			? playerOrRd
			: Number(playerOrRd?.ratingDeviation ?? playerOrRd?.rating_deviation ?? playerOrRd?.rd ?? 350);
		return Number.isFinite(rd) ? rd > PROVISIONAL_RD_THRESHOLD : true;
	}

	/**
	 * Calculate updated ratings and rating deviations for both players in a match.
	 * @param {object} playerA
	 * @param {object} playerB
	 * @param {number|"white"|"black"|"draw"} outcome - 1 for A win, 0.5 for draw, 0 for B win
	 * @param {number} [periodSeconds=0]
	 * @returns {{ playerA: object, playerB: object }}
	 */
	calculateNewRatings(playerA, playerB, outcome, periodSeconds = 0) {
		const scoreA = typeof outcome === "number"
			? outcome
			: outcome === "white" || outcome === "playerA"
				? 1
				: outcome === "black" || outcome === "playerB"
					? 0
					: 0.5;
		const scoreB = 1 - scoreA;
		return {
			playerA: this.calculateGlicko2Rating(playerA, playerB, scoreA, periodSeconds),
			playerB: this.calculateGlicko2Rating(playerB, playerA, scoreB, periodSeconds),
		};
	}

	inflateRatingDeviation(player, inactiveSeconds) {
		const result = this.calculateGlicko2Rating({ ...player, ratingDeviation: 350 }, { rating: player.rating }, 0.5, 0);
		const current = Number(player.ratingDeviation ?? player.rating_deviation ?? 350);
		const volatility = Number(player.volatility ?? 0.06);
		return { ...player, ratingDeviation: Math.min(350, Math.sqrt(current ** 2 + (GLICKO2_SCALE * volatility) ** 2 * Math.max(0, inactiveSeconds / (14 * 24 * 60 * 60)))), volatility: Number(player.volatility ?? 0.06), rating: player.rating ?? result.rating };
	}

	async updateGlicko2Ratings(player1Id, player2Id, winnerId, db = supabase) {
		if (!player1Id || !player2Id || player1Id === player2Id) throw new Error("Two different player IDs are required");
		const fetch = (id) => db.from("players").select("wallet_address, elo_rating, rating_deviation, volatility, version").eq("wallet_address", id).single();
		const [{ data: player1, error: error1 }, { data: player2, error: error2 }] = await Promise.all([fetch(player1Id), fetch(player2Id)]);
		if (error1) throw new Error(`Failed to fetch player 1: ${error1.message}`);
		if (error2) throw new Error(`Failed to fetch player 2: ${error2.message}`);
		const score1 = winnerId == null ? 0.5 : winnerId === player1Id ? 1 : winnerId === player2Id ? 0 : null;
		if (score1 === null) throw new Error("Winner ID must match one of the players");
		const next1 = this.calculateGlicko2Rating({ rating: player1.elo_rating, ratingDeviation: player1.rating_deviation, volatility: player1.volatility }, { rating: player2.elo_rating, ratingDeviation: player2.rating_deviation }, score1);
		const next2 = this.calculateGlicko2Rating({ rating: player2.elo_rating, ratingDeviation: player2.rating_deviation, volatility: player2.volatility }, { rating: player1.elo_rating, ratingDeviation: player1.rating_deviation }, 1 - score1);
		// Optimistic-locked writes (#472): WHERE version = $currentVersion + retry.
		const writeOne = (id, current, next) =>
			executeWithRetry(
				async () => {
					const hasVersion = current && Object.prototype.hasOwnProperty.call(current, "version");
					const currentVersion = current.version ?? 1;
					const patch = hasVersion
						? { elo_rating: next.rating, rating_deviation: next.ratingDeviation, volatility: next.volatility, version: currentVersion + 1 }
						: { elo_rating: next.rating, rating_deviation: next.ratingDeviation, volatility: next.volatility };
					let q = db.from("players").update(patch).eq("wallet_address", id);
					if (hasVersion) q = q.eq("version", currentVersion);
					const res = typeof q.maybeSingle === "function" ? await q.maybeSingle() : await q.single();
					if (res.error) {
						// Fallback for DBs without the version column yet: plain write.
						if (String(res.error.message || "").includes("version")) {
							const fallback = await db.from("players").update({ elo_rating: next.rating, rating_deviation: next.ratingDeviation, volatility: next.volatility }).eq("wallet_address", id);
							if (fallback.error) throw fallback.error;
							return fallback.data;
						}
						throw res.error;
					}
					if (!res.data) throw new OptimisticLockError(`Concurrent rating update for ${id}`);
					return res.data;
				},
				{ maxRetries: 3, baseDelayMs: 100, context: "elo-glicko2-update" }
			);
		await Promise.all([
			writeOne(player1Id, player1, next1),
			writeOne(player2Id, player2, next2),
		]);
		return { player1: next1, player2: next2 };
	}
	/**
	 * Calculate the expected score for player A against player B.
	 * @param {number} ratingA - Current rating of player A
	 * @param {number} ratingB - Current rating of player B
	 * @returns {number} Expected score between 0 and 1
	 */
	calculateExpectedScore(ratingA, ratingB) {
		return 1 / (1 + Math.pow(10, (ratingB - ratingA) / 400));
	}

	/**
	 * Calculate new rating based on expected score and actual result.
	 * @param {number} currentRating - Player's current rating
	 * @param {number} expectedScore - Expected score (from calculateExpectedScore)
	 * @param {number} actualScore - Actual score (1 = win, 0.5 = draw, 0 = loss)
	 * @param {number} [kFactor=32] - K-factor
	 * @returns {number} New rating (rounded to nearest integer)
	 */
	calculateNewRating(currentRating, expectedScore, actualScore, kFactor = DEFAULT_K_FACTOR) {
		const newRating = currentRating + kFactor * (actualScore - expectedScore);
		return Math.max(MIN_RATING, Math.round(newRating));
	}

	/**
	 * Update Elo ratings for both players after a game concludes.
	 * @param {string} player1Id - ID of player 1 (white)
	 * @param {string} player2Id - ID of player 2 (black)
	 * @param {string|null} winnerId - ID of winner, or null for draw
	 * @param {object} db - Supabase client instance
	 * @returns {Promise<object>} Updated ratings { player1: { old, new }, player2: { old, new } }
	 */
	async updateEloRatings(player1Id, player2Id, winnerId, db = supabase) {
		if (!player1Id || !player2Id) {
			throw new Error("Both player IDs are required");
		}
		if (player1Id === player2Id) {
			throw new Error("Players must be different");
		}

		const { data: player1, error: err1 } = await db
			.from("users")
			.select("id, wallet_address, elo_rating, version")
			.eq("id", player1Id)
			.single();

		if (err1) throw new Error(`Failed to fetch player 1: ${err1.message}`);
		if (!player1) throw new Error("Player 1 not found");

		const { data: player2, error: err2 } = await db
			.from("users")
			.select("id, wallet_address, elo_rating, version")
			.eq("id", player2Id)
			.single();

		if (err2) throw new Error(`Failed to fetch player 2: ${err2.message}`);
		if (!player2) throw new Error("Player 2 not found");

		const rating1 = player1.elo_rating ?? 1200;
		const rating2 = player2.elo_rating ?? 1200;
		const { data: playerStats, error: statsError } = await db
			.from("player_stats")
			.select("wallet_address, games_played")
			.in("wallet_address", [player1.wallet_address, player2.wallet_address]);
		if (statsError) throw new Error(`Failed to fetch player game counts: ${statsError.message}`);
		const gamesPlayedByWallet = new Map((playerStats || []).map((stats) => [stats.wallet_address, stats.games_played || 0]));

		const expected1 = this.calculateExpectedScore(rating1, rating2);
		const expected2 = this.calculateExpectedScore(rating2, rating1);

		let actual1, actual2;
		if (winnerId === null || winnerId === undefined) {
			actual1 = 0.5;
			actual2 = 0.5;
		} else if (winnerId === player1Id) {
			actual1 = 1;
			actual2 = 0;
		} else if (winnerId === player2Id) {
			actual1 = 0;
			actual2 = 1;
		} else {
			throw new Error("Winner ID must match one of the players");
		}

		const newRating1 = this.calculateNewRating(
			rating1,
			expected1,
			actual1,
			this.getKFactor(gamesPlayedByWallet.get(player1.wallet_address) || 0, rating1),
		);
		const newRating2 = this.calculateNewRating(
			rating2,
			expected2,
			actual2,
			this.getKFactor(gamesPlayedByWallet.get(player2.wallet_address) || 0, rating2),
		);

		// Optimistic-locked writes (#472): conditional on version + 3x retry.
		const writeRating = (id, current, newRating) =>
			executeWithRetry(
				async () => {
					const hasVersion = current && Object.prototype.hasOwnProperty.call(current, "version");
					const currentVersion = current.version ?? 1;
					let q = db.from("users").update(hasVersion ? { elo_rating: newRating, version: currentVersion + 1 } : { elo_rating: newRating }).eq("id", id);
					if (hasVersion) q = q.eq("version", currentVersion);
					const res = typeof q.maybeSingle === "function" ? await q.maybeSingle() : await q.single();
					// QueryBuilder update returns {data: rows[], error}; single()/maybeSingle() normalizes.
					// Treat empty data as a version collision.
					if (res.error) {
						if (String(res.error.message || "").includes("version")) {
							const fallback = await db.from("users").update({ elo_rating: newRating }).eq("id", id);
							if (fallback.error) throw new Error(`Failed to update rating: ${fallback.error.message}`);
							return fallback.data;
						}
						throw new Error(`Failed to update rating: ${res.error.message}`);
					}
					if (!res.data || (Array.isArray(res.data) && res.data.length === 0)) {
						throw new OptimisticLockError(`Concurrent rating update for ${id}`);
					}
					return res.data;
				},
				{ maxRetries: 3, baseDelayMs: 100, context: "elo-update" }
			);

		try {
			await writeRating(player1Id, player1, newRating1);
		} catch (e) {
			throw new Error(`Failed to update player 1 rating: ${e.message}`);
		}

		try {
			await writeRating(player2Id, player2, newRating2);
		} catch (e) {
			throw new Error(`Failed to update player 2 rating: ${e.message}`);
		}

		console.log(
			`[EloService] Ratings updated — P1: ${rating1}→${newRating1}, P2: ${rating2}→${newRating2}`,
		);

		return {
			player1: { old: rating1, new: newRating1 },
			player2: { old: rating2, new: newRating2 },
		};
	}
}

module.exports = new EloService();
