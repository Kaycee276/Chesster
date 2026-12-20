const { restoreArchivedMoves } = require("../services/moveArchive");
const supabase = require("../config/supabase");
const { queryWithRetry } = require("../config/db");
const { getRedisClient } = require("../config/redis");
const chessEngine = require("../services/chessEngine");
const escrowService = require("../services/escrowService");
const referralService = require("../services/referralService");

// Initialize escrow service
escrowService.init();

// On-chain MatchStatus enum values
const ON_CHAIN_STATUS = { PENDING: 0, ACTIVE: 1, RESOLVED: 2, REFUNDED: 3 };

// Stellar public keys (account IDs) are 56-character base32 strings beginning
// with "G". Contract addresses begin with "C". Anything else is rejected before
// it is ever placed into a query filter.
const STELLAR_ADDRESS_REGEX = /^[GC][A-Z2-7]{55}$/;

const ALLOWED_HISTORY_SORT_COLUMNS = new Set([
	"id",
	"game_code",
	"game_type",
	"status",
	"player_white_address",
	"player_black_address",
	"wager_amount",
	"winner",
	"created_at",
	"updated_at",
	"move_count",
	"end_reason",
]);
const MAX_HISTORY_PAGE = 1000;
const MAX_HISTORY_PAGE_SIZE = 100;

// Draw-by-agreement offer lifecycle constants (Issue #955).
const VALID_PLAYER_COLORS = new Set(["white", "black"]);
const DRAW_OFFER_TTL_MS = 30 * 1000;
const DRAW_OFFER_COOLDOWN_REDIS_TTL_SECONDS = 24 * 60 * 60;
const DRAW_OFFER_ACTIVE_REDIS_TTL_SECONDS = 60 * 60;
const MAX_IN_MEMORY_DRAW_TRACKERS = 10000;

function createHttpError(message, statusCode = 400) {
	const err = new Error(message);
	err.statusCode = statusCode;
	return err;
}

function normalizePlayerColor(playerColor) {
	if (typeof playerColor !== "string") return null;
	const normalized = playerColor.trim().toLowerCase();
	return VALID_PLAYER_COLORS.has(normalized) ? normalized : null;
}

function sanitizeDrawStateKeyPart(gameCode) {
	if (typeof gameCode !== "string") return null;
	const trimmed = gameCode.trim();
	if (!trimmed || /[\s\r\n\0]/.test(trimmed)) return null;
	return trimmed;
}

function setBoundedMapEntry(map, key, value) {
	if (!map.has(key) && map.size >= MAX_IN_MEMORY_DRAW_TRACKERS) {
		const oldestKey = map.keys().next().value;
		if (oldestKey !== undefined) map.delete(oldestKey);
	}
	map.set(key, value);
}

/**
 * Validates a caller-supplied wallet address against the strict Stellar address
 * format. Supabase/PostgREST's `.or()` filter is built from a raw string, so any
 * value that reaches it must first be proven safe — an address containing commas,
 * parentheses, or PostgREST operators could otherwise inject additional filter
 * clauses (SQL/filter injection). Returning a validated value keeps every call
 * site parameterized-by-construction.
 *
 * @param {string} address - Caller-supplied wallet address.
 * @returns {string} The validated address, unchanged.
 * @throws {Error} If the address is missing or not a well-formed Stellar address.
 */
function assertValidStellarAddress(address) {
	if (typeof address !== "string" || !STELLAR_ADDRESS_REGEX.test(address)) {
		throw new Error("Invalid wallet address");
	}
	return address;
}

// Soft-delete filter helper (#471): excludes rows where deleted_at is set.
// Guards on typeof query.is so unit-test mocks without `.is` keep working.
function applyNotDeleted(query) {
	if (query && typeof query.is === "function") {
		return query.is("deleted_at", null);
	}
	return query;
}

function applyNotArchived(query) {
	if (query && typeof query.eq === "function") {
		return query.eq("is_archived", false);
	}
	return query;
}

class GameModel {
	constructor() {
		// In-memory fallbacks used when Redis is unavailable or unconfigured (Issue #955).
		// Keyed by `${gameCode}:${playerColor}` -> last ply number
		this._drawOfferCooldowns = new Map();
		// Keyed by gameCode -> { offeredBy, ply, offeredAt, expiresAt }
		this._activeDrawOffers = new Map();
	}

	_getSafeRedisClient() {
		try {
			return getRedisClient();
		} catch {
			return null;
		}
	}

	_drawCooldownRedisKey(gameCode, playerColor) {
		return `draw_offer:cooldown:${gameCode}:${playerColor}`;
	}

	_activeDrawOfferRedisKey(gameCode) {
		return `draw_offer:active:${gameCode}`;
	}

	/**
	 * Retrieve the ply (move_count) at which `playerColor` last offered a draw
	 * in `gameCode`, or null if no prior offer is recorded.
	 *
	 * @param {string} gameCode
	 * @param {"white"|"black"} playerColor
	 * @returns {Promise<number|null>}
	 */
	async getLastDrawOfferPly(gameCode, playerColor) {
		const safeCode = sanitizeDrawStateKeyPart(gameCode);
		const safeColor = normalizePlayerColor(playerColor);
		if (!safeCode || !safeColor) return null;

		const redis = this._getSafeRedisClient();
		const redisKey = this._drawCooldownRedisKey(safeCode, safeColor);
		if (redis && typeof redis.get === "function") {
			try {
				const raw = await redis.get(redisKey);
				if (raw === null || raw === undefined) return null;
				const parsed = Number.parseInt(raw, 10);
				return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
			} catch {
				// Fall back to in-memory state if Redis fails.
			}
		}

		const fallback = this._drawOfferCooldowns.get(`${safeCode}:${safeColor}`);
		return typeof fallback === "number" && Number.isFinite(fallback) ? fallback : null;
	}

	/**
	 * Persist the ply at which `playerColor` offered a draw in `gameCode`.
	 *
	 * @param {string} gameCode
	 * @param {"white"|"black"} playerColor
	 * @param {number} ply
	 */
	async setLastDrawOfferPly(gameCode, playerColor, ply) {
		const safeCode = sanitizeDrawStateKeyPart(gameCode);
		const safeColor = normalizePlayerColor(playerColor);
		const safePly = Number.isFinite(Number(ply)) ? Math.max(0, Math.floor(Number(ply))) : 0;
		if (!safeCode || !safeColor) return;

		const redis = this._getSafeRedisClient();
		if (redis && typeof redis.set === "function") {
			try {
				await redis.set(
					this._drawCooldownRedisKey(safeCode, safeColor),
					String(safePly),
					"EX",
					DRAW_OFFER_COOLDOWN_REDIS_TTL_SECONDS,
				);
				return;
			} catch {
				// Fall back to in-memory state if Redis fails.
			}
		}

		setBoundedMapEntry(this._drawOfferCooldowns, `${safeCode}:${safeColor}`, safePly);
	}

	/**
	 * Retrieve metadata for the currently pending draw offer in `gameCode`.
	 *
	 * @param {string} gameCode
	 * @returns {Promise<{offeredBy: string, ply: number, offeredAt: number, expiresAt: number}|null>}
	 */
	async getActiveDrawOffer(gameCode) {
		const safeCode = sanitizeDrawStateKeyPart(gameCode);
		if (!safeCode) return null;

		const redis = this._getSafeRedisClient();
		if (redis && typeof redis.get === "function") {
			try {
				const raw = await redis.get(this._activeDrawOfferRedisKey(safeCode));
				if (!raw) return null;
				const parsed = JSON.parse(raw);
				return parsed && typeof parsed.expiresAt === "number" ? parsed : null;
			} catch {
				// Fall back to in-memory state.
			}
		}

		return this._activeDrawOffers.get(safeCode) || null;
	}

	/**
	 * Record metadata (including expiration timestamp) for an active draw offer.
	 *
	 * @param {string} gameCode
	 * @param {{offeredBy: "white"|"black", ply: number, offeredAt: number, expiresAt: number}} offerMeta
	 */
	async setActiveDrawOffer(gameCode, offerMeta) {
		const safeCode = sanitizeDrawStateKeyPart(gameCode);
		if (!safeCode || !offerMeta) return;

		const redis = this._getSafeRedisClient();
		if (redis && typeof redis.set === "function") {
			try {
				await redis.set(
					this._activeDrawOfferRedisKey(safeCode),
					JSON.stringify(offerMeta),
					"EX",
					DRAW_OFFER_ACTIVE_REDIS_TTL_SECONDS,
				);
				return;
			} catch {
				// Fall back to in-memory state if Redis fails.
			}
		}

		setBoundedMapEntry(this._activeDrawOffers, safeCode, offerMeta);
	}

	/**
	 * Check whether the tracked draw offer for `gameCode` has passed its 30s TTL.
	 * Returns false if no expiration metadata is tracked (e.g. legacy rows).
	 *
	 * @param {string} gameCode
	 * @param {number} [now=Date.now()]
	 * @returns {Promise<boolean>}
	 */
	async isDrawOfferExpired(gameCode, now = Date.now()) {
		const active = await this.getActiveDrawOffer(gameCode);
		if (!active || typeof active.expiresAt !== "number") return false;
		return now >= active.expiresAt;
	}

	/**
	 * Clear only the active pending draw-offer metadata (keeping per-color cooldowns intact).
	 *
	 * @param {string} gameCode
	 */
	async clearActiveDrawOffer(gameCode) {
		const safeCode = sanitizeDrawStateKeyPart(gameCode);
		if (!safeCode) return;

		this._activeDrawOffers.delete(safeCode);

		const redis = this._getSafeRedisClient();
		if (redis && typeof redis.del === "function") {
			try {
				await redis.del(this._activeDrawOfferRedisKey(safeCode));
			} catch {
				// Ignore non-fatal Redis cleanup error.
			}
		}
	}

	/**
	 * Clear all draw-offer metadata and cooldown entries for a completed game.
	 *
	 * @param {string} gameCode
	 */
	async clearDrawOfferState(gameCode) {
		const safeCode = sanitizeDrawStateKeyPart(gameCode);
		if (!safeCode) return;

		this._activeDrawOffers.delete(safeCode);
		this._drawOfferCooldowns.delete(`${safeCode}:white`);
		this._drawOfferCooldowns.delete(`${safeCode}:black`);

		const redis = this._getSafeRedisClient();
		if (redis && typeof redis.del === "function") {
			try {
				await redis.del(
					this._activeDrawOfferRedisKey(safeCode),
					this._drawCooldownRedisKey(safeCode, "white"),
					this._drawCooldownRedisKey(safeCode, "black"),
				);
			} catch {
				// Ignore non-fatal Redis cleanup error.
			}
		}
	}

	/**
	 * Persist `draw_offer: null` on the game row and remove active offer metadata
	 * without resetting player cooldowns (used for implicit decline and expiry).
	 *
	 * @param {string} gameCode
	 * @returns {Promise<object>}
	 */
	async clearDrawOffer(gameCode) {
		const { data, error } = await supabase
			.from("games")
			.update({ draw_offer: null })
			.eq("game_code", gameCode)
			.select()
			.single();

		if (error) throw error;
		await this.clearActiveDrawOffer(gameCode);
		return data;
	}

	async _creditReferralRake(dbGame, winner, onChain) {
		if (!dbGame?.id || winner === "draw") return;

		const loserWallet = winner === "white"
			? dbGame.player_black_address
			: dbGame.player_white_address;
		if (!loserWallet) return;

		const totalStaked = BigInt(onChain.totalStaked || 0);
		const feeBps = BigInt(process.env.PLATFORM_RAKE_BPS || "500");
		const rakeAmount = (totalStaked * feeBps) / 10000n;
		if (rakeAmount === 0n) return;

		try {
			await referralService.creditReferralCommission(dbGame.id, rakeAmount, loserWallet);
		} catch (error) {
			console.error(`[Referral] commission credit failed for ${dbGame.game_code}:`, error.message);
		}
	}

	_scheduleAntiCheatAnalysis(game) {
		if (!game?.id) return;
		const antiCheatService = require("../services/antiCheatService");
		antiCheatService.inspectGameSession(game.id).catch((error) => {
			console.error(`[AntiCheat] analysis failed for ${game.game_code}:`, error.message);
		});
	}

	async recordCheatAnalysis(gameId, analysis) {
		const white = analysis.white;
		const black = analysis.black;
		// Move time entropy telemetry flags (Issue #461), tagged by player.
		const antiCheatFlags = [white, black].flatMap((player) => (player.antiCheatFlags || []).map((flag) => ({
			...flag,
			color: player.color,
			playerAddress: player.playerAddress || null,
		})));
		const { error } = await supabase.from("games").update({
			white_cheat_suspicion: white.score,
			black_cheat_suspicion: black.score,
			cheat_flagged: white.flagged || black.flagged,
			anti_cheat_flags: antiCheatFlags,
			anti_cheat_analyzed_at: new Date().toISOString(),
		}).eq("id", gameId);
		if (error) throw error;

		const flags = [white, black]
			.filter((player) => player.flagged && player.playerAddress)
			.map((player) => ({
				game_id: gameId,
				player_address: player.playerAddress,
				anomaly_score: player.score,
				reasons: player.reasons,
			}));
		if (flags.length > 0) {
			const alerts = flags.map((flag) => {
				const player = [white, black].find((item) => item.playerAddress === flag.player_address);
				return {
					game_id: gameId,
					player_address: flag.player_address,
					suspicion_score: player?.suspicionScore ?? Math.round(flag.anomaly_score * 100),
					reasons: flag.reasons,
				};
			});
			for (const flag of flags) {
				await queryWithRetry(
					`INSERT INTO player_flags (game_id, player_address, anomaly_score, reasons)
					 VALUES ($1, $2, $3, $4::jsonb)
					 ON CONFLICT (game_id, player_address) DO NOTHING`,
					[gameId, flag.player_address, flag.anomaly_score, JSON.stringify(flag.reasons)],
					{ isReadOnly: false },
				);
			}
			for (const alert of alerts) {
				await queryWithRetry(
					`INSERT INTO anti_cheat_alerts (game_id, player_address, suspicion_score, reasons)
					 VALUES ($1, $2, $3, $4::jsonb)
					 ON CONFLICT (game_id, player_address) DO NOTHING`,
					[gameId, alert.player_address, alert.suspicion_score, JSON.stringify(alert.reasons)],
					{ isReadOnly: false },
				);
			}
		}
	}

	async createGame(
		gameType = "chess",
		wagerAmount = null,
		playerWhiteAddress = null,
		timeControlSeconds = 600,
		gameCode = null,
		timeControlPreset = null,
		timeIncrementSeconds = 0,
	) {
		if (!gameCode) gameCode = this.generateGameCode();
		const variant = [
			"standard",
			"blindfold",
			"fog_of_war",
			"chess960",
			"king_of_the_hill",
			"three_check",
		].includes(gameType)
			? gameType
			: "standard";
		const initialBoard =
			variant === "chess960" ? chessEngine.createChess960Board().board : chessEngine.initBoard();

		const insertPayload = {
			game_code: gameCode,
			game_type: gameType,
			variant,
			board_state: initialBoard,
			current_turn: "white",
			status: "waiting",
			wager_amount: wagerAmount,
			player_white_address: playerWhiteAddress,
			escrow_status: wagerAmount ? "pending" : null,
			time_control_seconds: timeControlSeconds,
			time_control_preset: timeControlPreset,
			time_increment_seconds: timeIncrementSeconds || 0,
			position_history: [chessEngine.getPositionKey(initialBoard, "white")],
			halfmove_clock: 0,
		};

		let { data, error } = await supabase
			.from("games")
			.insert(insertPayload)
			.select()
			.single();

		if (error && error.message && (error.message.includes("time_control_preset") || error.message.includes("time_increment_seconds"))) {
			delete insertPayload.time_control_preset;
			delete insertPayload.time_increment_seconds;
			const retry = await supabase
				.from("games")
				.insert(insertPayload)
				.select()
				.single();
			data = retry.data;
			error = retry.error;
		}

		if (error && error.message && (error.message.includes("position_history") || error.message.includes("halfmove_clock"))) {
			delete insertPayload.position_history;
			delete insertPayload.halfmove_clock;
			const retry = await supabase
				.from("games")
				.insert(insertPayload)
				.select()
				.single();
			data = retry.data;
			error = retry.error;
		}

		if (error) throw error;
		return data;
	}

	async joinGame(gameCode, playerColor, playerAddress = null) {
		let joinQuery = supabase
			.from("games")
			.select("*")
			.eq("game_code", gameCode);
		joinQuery = applyNotDeleted(joinQuery);
		const { data: game, error: fetchError } = await joinQuery.single();

		if (fetchError) {
			if (fetchError.code === "PGRST116") {
				const notFound = new Error("Game not found");
				notFound.statusCode = 404;
				throw notFound;
			}
			throw fetchError;
		}
		if (!game) {
			const notFound = new Error("Game not found");
			notFound.statusCode = 404;
			throw notFound;
		}
		if (game.status !== "waiting" && game.status !== "active") {
			const conflict = new Error("Challenge is no longer available");
			conflict.statusCode = 409;
			throw conflict;
		}

		// Prevent the same wallet from joining as both players
		if (playerAddress) {
			const otherColorAddress =
				playerColor === "white"
					? game.player_black_address
					: game.player_white_address;
			if (otherColorAddress === playerAddress) {
				throw new Error("You cannot play against yourself");
			}
		}

		const updateField =
			playerColor === "white" ? "player_white" : "player_black";
		if (game[updateField] === true) {
			const conflict = new Error("Player color already taken");
			conflict.statusCode = 409;
			throw conflict;
		}

		const addressField =
			playerColor === "white" ? "player_white_address" : "player_black_address";
		const otherField =
			playerColor === "white" ? "player_black" : "player_white";
		const bothPlayersJoined = game[otherField] === true;

		const now = new Date().toISOString();
		let updateQuery = supabase
			.from("games")
			.update({
				[updateField]: true,
				[addressField]: playerAddress,
				status: bothPlayersJoined ? "active" : "waiting",
				escrow_status: bothPlayersJoined && game.wager_amount ? "active" : game.escrow_status,
				...(bothPlayersJoined
					? { turn_started_at: now, game_started_at: now }
					: {}),
			})
			.eq("game_code", gameCode)
			.eq("status", game.status);
		updateQuery =
			game[updateField] === null || game[updateField] === undefined
				? updateQuery.is(updateField, null)
				: updateQuery.eq(updateField, false);
		const { data, error } = await updateQuery.select().single();

		if (error) {
			if (error.code === "PGRST116") {
				const conflict = new Error("Challenge is no longer available");
				conflict.statusCode = 409;
				throw conflict;
			}
			throw error;
		}
		return data;
	}

	async getGame(gameCode) {
		let gameQuery = supabase
			.from("games")
			.select("*")
			.eq("game_code", gameCode);
		gameQuery = applyNotDeleted(gameQuery);
		const { data: rawData, error } = await gameQuery.single();

		if (error) throw error;
		let data = rawData;

		// Auto-cancel waiting games that have been open for over 1 hour.
		if (data && data.status === "waiting") {
			const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
			if (data.created_at < oneHourAgo) {
				const { data: cancelled } = await supabase
					.from("games")
					.update({ status: "cancelled" })
					.eq("game_code", gameCode)
					.select()
					.single();
				return cancelled ?? data;
			}
		}

		// Retry escrow settlement if the game is finished but settlement never
		// completed (e.g. server restarted). Set resolving synchronously before
		// spawning the async call to prevent concurrent duplicate transactions.
		if (
			data &&
			data.status === "finished" &&
			data.wager_amount &&
			data.escrow_status !== "settled" &&
			data.escrow_status !== "failed" &&
			data.escrow_status !== "refunded" &&
			data.escrow_status !== "resolving"
		) {
			await supabase.from("games").update({ escrow_status: "resolving" }).eq("game_code", gameCode);
			data = { ...data, escrow_status: "resolving" };
			this._settleEscrow(gameCode, data, data.winner, data.end_reason).catch((err) => {
				console.error(`[Escrow] retry _settleEscrow for ${gameCode}:`, err.message);
			});
		}

		// If still resolving, fetch fresh DB state so the client gets the latest
		// escrow_status (settled/failed) if _settleEscrow just finished.
		if (data && data.escrow_status === "resolving") {
			const { data: fresh } = await supabase
				.from("games")
				.select("escrow_status, escrow_resolve_tx")
				.eq("game_code", gameCode)
				.single();
			if (fresh) data = { ...data, ...fresh };
		}

		return data;
	}

	async getPendingGames() {
		const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();

		let pendingQuery = supabase
			.from("games")
			.select(
				"game_code, created_at, wager_amount, time_control_seconds, time_increment_seconds, variant, game_type, token_address, escrow_status, player_white_address"
			)
			.eq("status", "waiting")
			.order("created_at", { ascending: false })
			.limit(30);
		pendingQuery = applyNotDeleted(pendingQuery);
		const { data, error } = await pendingQuery;

		if (error) throw error;

		// Mark expired games as cancelled (non-blocking)
		const expired = data.filter((g) => g.created_at < oneHourAgo);
		if (expired.length > 0) {
			const codes = expired.map((g) => g.game_code);
			supabase
				.from("games")
				.update({ status: "cancelled" })
				.in("game_code", codes)
				.then(() => {
					console.log(`[GameModel] Cancelled ${codes.length} expired pending games`);
				})
				.catch(console.error);
		}

		// Return only games still within the 1-hour window
		return data.filter((g) => g.created_at >= oneHourAgo);
	}

	/**
	 * Cancel an open lobby created by `playerAddress`.
	 *
	 * Only waiting lobbies may be cancelled, and only by the wallet that
	 * created them. Wagered lobbies are moved to `expired` with a refund
	 * marker so the existing cleanup worker can issue the on-chain refund.
	 */
	async cancelPendingGame(gameCode, playerAddress) {
		if (!playerAddress) throw new Error("Player address is required");

		let gameQuery = supabase
			.from("games")
			.select("id, game_code, status, wager_amount, escrow_status, player_white_address")
			.eq("game_code", gameCode);
		gameQuery = applyNotDeleted(gameQuery);
		const { data: game, error: fetchError } = await gameQuery.single();

		if (fetchError) {
			if (fetchError.code === "PGRST116") {
				const notFound = new Error("Game not found");
				notFound.statusCode = 404;
				throw notFound;
			}
			throw fetchError;
		}
		if (!game) {
			const notFound = new Error("Game not found");
			notFound.statusCode = 404;
			throw notFound;
		}
		if (game.status !== "waiting") {
			const conflict = new Error("Challenge is no longer available");
			conflict.statusCode = 409;
			throw conflict;
		}
		if (game.player_white_address !== playerAddress) {
			const forbidden = new Error("Only the challenge creator can cancel it");
			forbidden.statusCode = 403;
			throw forbidden;
		}

		const hasPendingWager = Boolean(game.wager_amount) && game.escrow_status === "pending";
		const { data, error } = await supabase
			.from("games")
			.update({
				status: hasPendingWager ? "expired" : "cancelled",
				...(hasPendingWager ? { escrow_refund_status: "none" } : {}),
			})
			.eq("game_code", gameCode)
			.eq("status", "waiting")
			.select()
			.single();

		if (error) {
			if (error.code === "PGRST116") {
				const conflict = new Error("Challenge is no longer available");
				conflict.statusCode = 409;
				throw conflict;
			}
			throw error;
		}
		if (!data) {
			const conflict = new Error("Challenge is no longer available");
			conflict.statusCode = 409;
			throw conflict;
		}
		return data;
	}

	/**
	 * End a game when the shared timer expires.
	 * Winner = player with the most material on the board (by piece value).
	 * Piece values: Q=9, R=5, B=3, N=3, P=1. Draw if equal.
	 */
	async endByTime(gameCode) {
		const game = await this.getGame(gameCode);
		if (!game || game.status !== "active") return game;

		const PIECE_VALUE = { q: 9, r: 5, b: 3, n: 3, p: 1 };
		let whiteScore = 0;
		let blackScore = 0;

		for (const row of game.board_state) {
			for (const cell of row) {
				if (cell === "." || cell.toLowerCase() === "k") continue;
				const val = PIECE_VALUE[cell.toLowerCase()] || 0;
				if (cell === cell.toUpperCase()) whiteScore += val;
				else blackScore += val;
			}
		}

		const winner = whiteScore > blackScore ? "white" : blackScore > whiteScore ? "black" : "draw";

		const { data, error } = await supabase
			.from("games")
			.update({
				status: "finished", winner, end_reason: "time",
				...(game.wager_amount ? { escrow_status: "resolving" } : {}),
			})
			.eq("game_code", gameCode)
			.select()
			.single();

		if (error) throw error;

		await this.clearDrawOfferState(gameCode);

		this._settleEscrow(gameCode, data, winner).catch((err) => {
			console.error(`[Escrow] _settleEscrow threw for ${gameCode}:`, err.message);
		});
		this._scheduleAntiCheatAnalysis(data);

		console.log(`[GameModel] ${gameCode} ended by time — white ${whiteScore} vs black ${blackScore} → ${winner}`);
		return data;
	}

	/**
	 * End a game because one player's clock ran out (flag fall).
	 * Standard chess rule: the player whose flag fell loses outright.
	 * @param {string} gameCode
	 * @param {"white"|"black"} loserColor
	 */
	async endByFlag(gameCode, loserColor) {
		const game = await this.getGame(gameCode);
		if (!game || game.status !== "active") return game;

		const winner = loserColor === "white" ? "black" : "white";

		const { data, error } = await supabase
			.from("games")
			.update({
				status: "finished", winner, end_reason: "time",
				...(game.wager_amount ? { escrow_status: "resolving" } : {}),
			})
			.eq("game_code", gameCode)
			.select()
			.single();

		if (error) throw error;

		await this.clearDrawOfferState(gameCode);

		this._settleEscrow(gameCode, data, winner).catch((err) => {
			console.error(`[Escrow] _settleEscrow threw for ${gameCode}:`, err.message);
		});
		this._scheduleAntiCheatAnalysis(data);

		console.log(`[GameModel] ${gameCode} ended by flag fall — ${loserColor} ran out of time, ${winner} wins`);
		return data;
	}

	/**
	 * Auto-forfeit a game because a player failed to reconnect within the
	 * Socket.io reconnect grace period.
	 * @param {string} gameCode
	 * @param {"white"|"black"} disconnectedColor
	 */
	async forfeitByDisconnect(gameCode, disconnectedColor) {
		const game = await this.getGame(gameCode);
		if (!game || game.status !== "active") return game;

		const winner = disconnectedColor === "white" ? "black" : "white";

		const { data, error } = await supabase
			.from("games")
			.update({
				status: "finished", winner, end_reason: "disconnect",
				...(game.wager_amount ? { escrow_status: "resolving" } : {}),
			})
			.eq("game_code", gameCode)
			.select()
			.single();

		if (error) throw error;

		await this.clearDrawOfferState(gameCode);

		this._settleEscrow(gameCode, data, winner, "disconnect").catch((err) => {
			console.error(`[Escrow] _settleEscrow threw for ${gameCode}:`, err.message);
		});
		this._scheduleAntiCheatAnalysis(data);

		console.log(`[GameModel] ${gameCode} auto-forfeited — ${disconnectedColor} failed to reconnect, ${winner} wins`);
		return data;
	}

	/**
	 * Resolve on-chain escrow for a finished game.
	 * Players deposit XLM directly via the frontend, so we only need to call
	 * resolveMatch (coordinator role) — or, for a disconnect auto-forfeit
	 * (Issue #39), the dedicated forfeit_match entrypoint so the on-chain
	 * event trail (Issue #24) distinguishes forfeits from normal
	 * coordinator-adjudicated resolutions. Checks on-chain state first.
	 *
	 * @param {string} gameCode  - human-readable game code
	 * @param {object} dbGame    - full game row from DB (needs player addresses)
	 * @param {string} winner    - "white" | "black" | "draw"
	 * @param {string} [endReason] - dbGame.end_reason, e.g. "disconnect" routes
	 *                               through forfeit_match instead of resolve_match
	 */
	async _settleEscrow(gameCode, dbGame, winner, endReason = null) {
		try {
			const leaderboardService = require("../services/leaderboardService");
			leaderboardService.syncPlayerStats(dbGame).catch(() => {});
		} catch (_) {}

		if (!dbGame.wager_amount) return; // free game, no escrow

		// ── 1. Fetch on-chain match state ────────────────────────────────────
		let onChain;
		try {
			onChain = await escrowService.getMatch(gameCode);
		} catch (err) {
			console.error(`[Escrow] getMatch failed for ${gameCode}:`, err.message);
			await supabase.from("games").update({ escrow_status: "failed" }).eq("game_code", gameCode);
			return;
		}

		const chainStatus = onChain.status; // 0=PENDING 1=ACTIVE 2=RESOLVED 3=REFUNDED

		// ── 2. Already resolved / refunded ───────────────────────────────────
		if (chainStatus === ON_CHAIN_STATUS.RESOLVED) {
			await supabase.from("games").update({ escrow_status: "settled" }).eq("game_code", gameCode);
			await this._creditReferralRake(dbGame, winner, onChain);
			console.log(`[Escrow] ${gameCode} already RESOLVED on-chain — DB updated`);
			return;
		}
		if (chainStatus === ON_CHAIN_STATUS.REFUNDED) {
			await supabase.from("games").update({ escrow_status: "refunded" }).eq("game_code", gameCode);
			console.log(`[Escrow] ${gameCode} already REFUNDED on-chain — DB updated`);
			return;
		}

		// ── 3. Match not found on-chain ───────────────────────────────────────
		if (onChain.createdAt === 0) {
			console.error(`[Escrow] ${gameCode} not found on-chain — player may not have deposited`);
			await supabase.from("games").update({ escrow_status: "failed" }).eq("game_code", gameCode);
			return;
		}

		// ── 4. Match is PENDING (player2 never deposited) — can't resolve ────
		if (chainStatus === ON_CHAIN_STATUS.PENDING) {
			console.error(`[Escrow] ${gameCode} is PENDING on-chain — player2 never deposited XLM`);
			try {
				const receipt = await escrowService.refundUnresolvedMatch(gameCode);
				await supabase.from("games").update({ escrow_status: "refunded", escrow_resolve_tx: receipt.hash }).eq("game_code", gameCode);
			} catch (refundErr) {
				console.error(`[Escrow] refund fallback failed for ${gameCode}:`, refundErr.message);
				await supabase.from("games").update({ escrow_status: "failed" }).eq("game_code", gameCode);
			}
			return;
		}

		// ── 5. Match is ACTIVE — resolve it ──────────────────────────────────
		// (resolving status already set by caller before spawning this function)

		try {
			let receipt;
			if (winner === "draw") {
				receipt = await escrowService.resolveAsDraw(gameCode);
			} else if (endReason === "disconnect") {
				// Disconnect auto-forfeit (Issue #39): route through the contract's
				// dedicated forfeit_match entrypoint instead of resolve_match, using
				// the on-chain address of the *disconnected* player (the losing side).
				const forfeitingAddress = winner === "white" ? onChain.player2 : onChain.player1;

				if (!forfeitingAddress) {
					console.error(`[Escrow] ${gameCode} — no on-chain address for forfeiting player (winner="${winner}")`);
					await supabase.from("games").update({ escrow_status: "failed" }).eq("game_code", gameCode);
					return;
				}

				receipt = await escrowService.forfeitMatch(gameCode, forfeitingAddress);
			} else {
				// Use the on-chain player addresses (from getMatch above) rather than
				// the DB addresses. The contract's resolveMatch checks
				// `winner == m.player1 || winner == m.player2`, so using the exact
				// addresses already stored on-chain eliminates any mismatch revert.
				// player1 = createMatch caller = white, player2 = joinMatch caller = black.
				const winnerAddress = winner === "white" ? onChain.player1 : onChain.player2;

				if (!winnerAddress || winnerAddress === "0x0000000000000000000000000000000000000000") {
					console.error(`[Escrow] ${gameCode} — no on-chain address for winner="${winner}"`);
					await supabase.from("games").update({ escrow_status: "failed" }).eq("game_code", gameCode);
					return;
				}

				receipt = await escrowService.resolveWithWinner(gameCode, winnerAddress);
			}

			await supabase
				.from("games")
				.update({ escrow_resolve_tx: receipt.hash, escrow_status: "settled" })
				.eq("game_code", gameCode);
			await this._creditReferralRake(dbGame, winner, onChain);

			console.log(`[Escrow] ${gameCode} settled — tx: ${receipt.hash}`);
		} catch (resolveErr) {
			console.error(`[Escrow] resolveMatch FAILED for ${gameCode}:`, resolveErr.message);
			// Re-check on-chain: another concurrent _settleEscrow call may have already
			// resolved the match (race condition during Stellar ledger confirmation).
			try {
				const recheck = await escrowService.getMatch(gameCode);
				if (recheck.status === ON_CHAIN_STATUS.RESOLVED) {
					console.log(`[Escrow] ${gameCode} already RESOLVED on-chain (race condition) — marking settled`);
					// Try to recover the resolve tx hash from the original error receipt
					const raceTxHash = resolveErr?.receipt?.hash ?? resolveErr?.transaction?.hash ?? null;
					await supabase.from("games").update({
						escrow_status: "settled",
						...(raceTxHash ? { escrow_resolve_tx: raceTxHash } : {}),
					}).eq("game_code", gameCode);
					await this._creditReferralRake(dbGame, winner, recheck);
					return;
				}
			} catch (_) { /* ignore recheck failure */ }
			await supabase.from("games").update({ escrow_status: "failed" }).eq("game_code", gameCode);
		}
	}

	async makeMove(gameCode, from, to, promotion = null) {
		const game = await this.getGame(gameCode);

		if (game.status !== "active") throw new Error("Game not active");

		const validation = chessEngine.isValidVariantMove(
			game.board_state,
			from,
			to,
			game.current_turn,
			game.variant || game.game_type,
			game.last_move,
		);
		if (!validation.valid) throw new Error(validation.reason || "Invalid move");

		const piece = game.board_state[from[0]][from[1]];
		const isPromotion =
			piece.toLowerCase() === "p" && (to[0] === 0 || to[0] === 7);

		if (isPromotion && !promotion) {
			throw new Error("Promotion piece required");
		}

		const newBoard = chessEngine.makeMove(
			game.board_state,
			from,
			to,
			promotion,
			validation.enPassant,
		);
		const nextTurn = game.current_turn === "white" ? "black" : "white";

		// Track captured pieces
		const newCapturedWhite = [...(game.captured_white || [])];
		const newCapturedBlack = [...(game.captured_black || [])];

		const targetPiece = game.board_state[to[0]][to[1]];
		if (targetPiece !== ".") {
			// uppercase = white piece captured by black; lowercase = black piece captured by white
			if (targetPiece === targetPiece.toUpperCase()) {
				newCapturedWhite.push(targetPiece);
			} else {
				newCapturedBlack.push(targetPiece);
			}
		}

		// Handle en passant: the captured pawn is on the same row as the attacker
		if (validation.enPassant) {
			const epRow = game.current_turn === "white" ? to[0] + 1 : to[0] - 1;
			const epPiece = game.board_state[epRow][to[1]];
			if (epPiece !== ".") {
				if (epPiece === epPiece.toUpperCase()) {
					newCapturedWhite.push(epPiece);
				} else {
					newCapturedBlack.push(epPiece);
				}
			}
		}
		// Check if the opponent's king was directly captured
		const opponentKing = nextTurn === "white" ? "K" : "k";
		const kingCaptured = !newBoard.some((row) => row.includes(opponentKing));

		const isCheck = kingCaptured ? false : chessEngine.isKingInCheck(newBoard, nextTurn);
		const isCheckmate = kingCaptured ? false : chessEngine.isCheckmate(newBoard, nextTurn, {
			from,
			to,
			piece,
		});
		const isStalemate = kingCaptured ? false : chessEngine.isStalemate(newBoard, nextTurn, {
			from,
			to,
			piece,
		});

		// FIDE draw tracking: the halfmove clock resets on any pawn move or
		// capture (including en passant), and otherwise increments. The
		// position key covers piece placement, turn, castling rights and en
		// passant target, letting us detect repeated positions.
		const isCapture = targetPiece !== "." || Boolean(validation.enPassant);
		const isPawnMove = piece.toLowerCase() === "p";
		const newHalfmoveClock = isPawnMove || isCapture ? 0 : (game.halfmove_clock || 0) + 1;
		const newPositionKey = chessEngine.getPositionKey(newBoard, nextTurn);
		const newPositionHistory = [...(game.position_history || []), newPositionKey];
		const drawCheck = chessEngine.checkDrawConditions(newPositionKey, newPositionHistory, newHalfmoveClock);

		let newStatus = game.status;
		let winner = null;
		let endReason = null;

		let whiteChecks = Number(game.white_checks || 0);
		let blackChecks = Number(game.black_checks || 0);
		if (game.variant === "three_check" && isCheck) {
			if (game.current_turn === "white") whiteChecks += 1;
			else blackChecks += 1;
		}
		const variantVictory = chessEngine.evaluateVariantVictory(newBoard, game.variant, {
			whiteChecks,
			blackChecks,
		});

		if (kingCaptured || isCheckmate) {
			newStatus = "finished";
			winner = game.current_turn;
			endReason = "checkmate";
		} else if (variantVictory.isOver) {
			newStatus = "finished";
			winner = variantVictory.winner;
			endReason = variantVictory.endReason;
		} else if (isStalemate) {
			newStatus = "finished";
			winner = "draw";
			endReason = "stalemate";
		} else if (drawCheck.isDraw) {
			newStatus = "finished";
			winner = "draw";
			endReason = drawCheck.reason;
		}

		const drawClaimable = newStatus === "active" && drawCheck.canClaimDraw;
		const activeDrawOfferExpired = game.draw_offer
			? await this.isDrawOfferExpired(gameCode)
			: false;
		const opponentDeclinedDrawOffer =
			Boolean(game.draw_offer) && game.draw_offer !== game.current_turn;
		const nextDrawOffer =
			newStatus !== "active" || opponentDeclinedDrawOffer || activeDrawOfferExpired
				? null
				: game.draw_offer || null;

		const { data: updatedGame, error: updateError } = await supabase
			.from("games")
			.update({
				board_state: newBoard,
				current_turn: nextTurn,
				last_move: { from, to, piece },
				in_check: isCheck,
				status: newStatus,
				winner: winner,
				end_reason: endReason,
				captured_white: newCapturedWhite,
				captured_black: newCapturedBlack,
				turn_started_at: new Date().toISOString(),
				draw_offer: nextDrawOffer,
				halfmove_clock: newHalfmoveClock,
				position_history: newPositionHistory,
				draw_claimable: drawClaimable,
				draw_claim_reason: drawClaimable ? drawCheck.reason : null,
				// Set resolving atomically so the socket event already carries it,
				// preventing both clients from re-triggering _settleEscrow on poll.
				...(newStatus === "finished" && game.wager_amount ? { escrow_status: "resolving" } : {}),
			})
			.eq("game_code", gameCode)
			.select()
			.single();

		if (updateError) throw updateError;

		if (newStatus !== "active") {
			await this.clearDrawOfferState(gameCode);
		} else if (opponentDeclinedDrawOffer || activeDrawOfferExpired) {
			await this.clearActiveDrawOffer(gameCode);
		}

		// If game finished, resolve on-chain escrow (non-blocking — don't fail the move)
		if (newStatus === "finished" && updatedGame.wager_amount) {
			this._settleEscrow(gameCode, updatedGame, winner).catch((err) => {
				console.error(`[Escrow] _settleEscrow threw for ${gameCode}:`, err.message);
			});
		}

		const { error: moveError } = await supabase.from("moves").insert({
			game_id: game.id,
			move_number: game.move_count + 1,
			player: game.current_turn,
			from_position: from,
			to_position: to,
			piece: piece,
			board_state_after: newBoard,
			is_check: isCheck,
			is_checkmate: isCheckmate,
			promotion: promotion,
		});

		if (moveError) throw moveError;

		await supabase
			.from("games")
			.update({ move_count: game.move_count + 1 })
			.eq("game_code", gameCode);

		const antiCheatService = require("../services/antiCheatService");
		antiCheatService.recordMove({
			gameId: game.id,
			gameCode,
			color: game.current_turn,
			playerAddress: game.current_turn === "white"
				? game.player_white_address
				: game.player_black_address,
			moveNumber: game.move_count + 1,
			move: { from, to, promotion },
			boardBefore: game.board_state,
			boardAfter: newBoard,
			turnStartedAt: game.turn_started_at,
		}).then(() => {
			if (newStatus === "finished") this._scheduleAntiCheatAnalysis(updatedGame);
		}).catch((error) => {
			console.error(`[AntiCheat] move telemetry failed for ${gameCode}:`, error.message);
		});

		return updatedGame;
	}

	async resignGame(gameCode, playerColor) {
		const winner = playerColor === "white" ? "black" : "white";
		const { data: gameRow, error: fetchErr } = await supabase
			.from("games").select("wager_amount").eq("game_code", gameCode).single();
		if (fetchErr) throw fetchErr;

		const { data, error } = await supabase
			.from("games")
			.update({
				status: "finished", winner, end_reason: "resignation",
				...(gameRow.wager_amount ? { escrow_status: "resolving" } : {}),
			})
			.eq("game_code", gameCode)
			.select()
			.single();

		if (error) throw error;

		await this.clearDrawOfferState(gameCode);

		this._settleEscrow(gameCode, data, winner).catch((err) => {
			console.error(`[Escrow] _settleEscrow threw for ${gameCode}:`, err.message);
		});
		this._scheduleAntiCheatAnalysis(data);

		return data;
	}

	async offerDraw(gameCode, playerColor, options = {}) {
		const safeColor = normalizePlayerColor(playerColor);
		if (!safeColor) {
			throw createHttpError("Invalid player color", 400);
		}

		const { data, error } = await supabase
			.from("games")
			.update({ draw_offer: safeColor })
			.eq("game_code", gameCode)
			.select()
			.single();

		if (error) throw error;

		const ply = Number.isFinite(Number(options.currentPly))
			? Math.max(0, Math.floor(Number(options.currentPly)))
			: Math.max(0, Math.floor(Number(data?.move_count ?? 0)));
		const offeredAt = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now();
		const expiresAt = offeredAt + DRAW_OFFER_TTL_MS;

		await this.setLastDrawOfferPly(gameCode, safeColor, ply);
		await this.setActiveDrawOffer(gameCode, {
			offeredBy: safeColor,
			ply,
			offeredAt,
			expiresAt,
		});

		return data;
	}

	async acceptDraw(gameCode, playerColor = null) {
		const existing = await this.getGame(gameCode);
		if (!existing) throw createHttpError("Game not found", 404);
		if (existing.status !== "active") throw createHttpError("Game is not active", 400);
		if (!existing.draw_offer) throw createHttpError("No draw offer pending", 400);

		if (playerColor !== null && playerColor !== undefined) {
			const safeColor = normalizePlayerColor(playerColor);
			if (!safeColor) throw createHttpError("Invalid player color", 400);
			if (existing.draw_offer === safeColor) {
				throw createHttpError("Cannot accept your own draw offer", 400);
			}
		}

		if (await this.isDrawOfferExpired(gameCode)) {
			await this.clearDrawOffer(gameCode);
			throw createHttpError("Draw offer has expired", 400);
		}

		const { data, error } = await supabase
			.from("games")
			.update({
				status: "finished", winner: "draw", draw_offer: null, end_reason: "draw_agreed",
				...(existing.wager_amount ? { escrow_status: "resolving" } : {}),
			})
			.eq("game_code", gameCode)
			.select()
			.single();

		if (error) throw error;
		if (!data) throw new Error("Game could not be updated — it may have already ended");

		await this.clearDrawOfferState(gameCode);

		this._settleEscrow(gameCode, data, "draw").catch((err) => {
			console.error(`[Escrow] _settleEscrow threw for ${gameCode}:`, err.message);
		});
		this._scheduleAntiCheatAnalysis(data);

		return data;
	}

	/**
	 * Claim a draw under the FIDE threefold repetition or 50-move rule.
	 * Either player may invoke this once the position has repeated three
	 * times or 50 moves have passed without a pawn move or capture.
	 * @param {string} gameCode
	 */
	async claimDraw(gameCode) {
		const existing = await this.getGame(gameCode);
		if (!existing) throw new Error("Game not found");
		if (existing.status !== "active") throw new Error("Game is not active");

		const positionKey = chessEngine.getPositionKey(existing.board_state, existing.current_turn);
		const drawCheck = chessEngine.checkDrawConditions(
			positionKey,
			existing.position_history || [],
			existing.halfmove_clock || 0,
		);

		if (!drawCheck.isDraw && !drawCheck.canClaimDraw) {
			throw new Error("Draw cannot be claimed yet");
		}

		const { data, error } = await supabase
			.from("games")
			.update({
				status: "finished", winner: "draw", draw_offer: null,
				end_reason: drawCheck.reason, draw_claimable: false, draw_claim_reason: null,
				...(existing.wager_amount ? { escrow_status: "resolving" } : {}),
			})
			.eq("game_code", gameCode)
			.select()
			.single();

		if (error) throw error;
		if (!data) throw new Error("Game could not be updated — it may have already ended");

		await this.clearDrawOfferState(gameCode);

		this._settleEscrow(gameCode, data, "draw").catch((err) => {
			console.error(`[Escrow] _settleEscrow threw for ${gameCode}:`, err.message);
		});

		return data;
	}

	async forfeitTurn(gameCode) {
		const game = await this.getGame(gameCode);
		if (!game || game.status !== "active") return game;

		const nextTurn = game.current_turn === "white" ? "black" : "white";
		const { data, error } = await supabase
			.from("games")
			.update({
				current_turn: nextTurn,
				turn_started_at: new Date().toISOString(),
			})
			.eq("game_code", gameCode)
			.select()
			.single();

		if (error) throw error;
		return data;
	}

	async getMoves(gameCode) {
		const game = await this.getGame(gameCode);

		const { data, error } = await supabase
			.from("moves")
			.select("*")
			.eq("game_id", game.id)
			.order("move_number", { ascending: true });

		if (error) throw error;
		return restoreArchivedMoves(game, data || []);
	}

	async getChatMessages(gameCode) {
		const { data, error } = await supabase
			.from("chat_messages")
			.select("id, player_color, message, created_at")
			.eq("game_code", gameCode)
			.order("created_at", { ascending: true })
			.limit(200);

		if (error) throw new Error(error.message);
		return data || [];
	}

	async getGameHistory(filters = {}) {
		const {
			playerAddress = null,
			status = null,
			dateFrom = null,
			dateTo = null,
			page = 1,
			pageSize = 20,
			sortBy = "created_at",
			sortOrder = "desc",
			cursor = null,
		} = filters;

		const cursorId = typeof cursor === "object" && cursor !== null ? cursor.id : (cursor ? String(cursor).trim() : null);

		// Parse and validate page parameter
		let pageNum = 1;
		if (page !== undefined && page !== null && page !== "") {
			const rawPage = typeof page === "string" ? page.trim() : page;
			const parsed = Number(rawPage);
			if (!/^-?\d+$/.test(String(rawPage)) || !Number.isInteger(parsed) || parsed < 1) {
				throw new Error("Invalid page: must be a positive integer greater than or equal to 1");
			}
			if (parsed > MAX_HISTORY_PAGE) {
				throw new Error(`Page exceeds maximum allowed limit of ${MAX_HISTORY_PAGE}`);
			}
			pageNum = parsed;
		}

		// Parse and validate pageSize parameter
		let size = 20;
		if (pageSize !== undefined && pageSize !== null && pageSize !== "") {
			const rawSize = typeof pageSize === "string" ? pageSize.trim() : pageSize;
			const parsed = Number(rawSize);
			if (!/^-?\d+$/.test(String(rawSize)) || !Number.isInteger(parsed) || parsed < 1) {
				throw new Error("Invalid pageSize: must be a positive integer between 1 and 100");
			}
			size = Math.min(MAX_HISTORY_PAGE_SIZE, parsed);
		}

		// Validate sortBy column against allowlist
		const cleanSortBy = typeof sortBy === "string" ? sortBy.trim() : "created_at";
		if (!ALLOWED_HISTORY_SORT_COLUMNS.has(cleanSortBy)) {
			throw new Error(
				`Invalid sortBy column: '${cleanSortBy}'. Allowed columns: ${Array.from(ALLOWED_HISTORY_SORT_COLUMNS).join(", ")}`
			);
		}

		// Normalize sort direction to ascending or descending
		const rawOrder = typeof sortOrder === "string" ? sortOrder.trim().toLowerCase() : "desc";
		let sortDirection;
		if (rawOrder === "asc" || rawOrder === "ascending") {
			sortDirection = true;
		} else if (rawOrder === "desc" || rawOrder === "descending") {
			sortDirection = false;
		} else {
			throw new Error("Invalid sortOrder: must be 'asc' or 'desc'");
		}

		let query = supabase
			.from("games")
			.select(
				"id, game_code, game_type, status, player_white_address, player_black_address, wager_amount, winner, created_at, updated_at, move_count, end_reason",
				{ count: "exact" }
			);

		// Soft-delete filter (#471): hide deleted games by default.
		query = applyNotDeleted(query);

		if (playerAddress) {
			// Reject any value that is not a well-formed Stellar address before it
			// is interpolated into the PostgREST `.or()` filter string, preventing
			// filter/SQL injection via crafted address input.
			const safeAddress = assertValidStellarAddress(playerAddress);
			query = query.or(`player_white_address.eq.${safeAddress},player_black_address.eq.${safeAddress}`);
		}

		if (status) {
			query = query.eq("status", status);
		}

		if (dateFrom) {
			query = query.gte("created_at", dateFrom);
		}

		if (dateTo) {
			query = query.lte("created_at", dateTo);
		}

		let cursorGame = null;
		if (cursorId) {
			const cursorQuery = supabase
				.from("games")
				.select("id, created_at, updated_at")
				.eq("id", cursorId);
			const res = typeof cursorQuery.maybeSingle === "function"
				? await cursorQuery.maybeSingle()
				: await cursorQuery.single();
			cursorGame = res?.data || null;
			if (cursorGame && cursorGame.created_at && cleanSortBy === "created_at") {
				if (!sortDirection) {
					query = query.lt("created_at", cursorGame.created_at);
				} else {
					query = query.gt("created_at", cursorGame.created_at);
				}
			}
		}

		query = query.order(cleanSortBy, { ascending: sortDirection });

		let data, error, count;
		if (cursorId && cursorGame) {
			query = query.limit(size + 1);
			const res = await query;
			data = res.data;
			error = res.error;
			count = res.count;
		} else {
			const offset = (pageNum - 1) * size;
			query = query.range(offset, offset + size);
			const res = await query;
			data = res.data;
			error = res.error;
			count = res.count;
		}

		if (error) throw error;

		const rows = data || [];
		const hasMore = rows.length > size;
		const paginatedData = hasMore ? rows.slice(0, size) : rows;
		const nextCursor = hasMore && paginatedData.length > 0 ? paginatedData[paginatedData.length - 1].id : null;
		const totalPages = count !== null && count !== undefined ? Math.ceil(count / size) : (hasMore ? pageNum + 1 : pageNum);

		return {
			data: paginatedData,
			nextCursor,
			hasMore,
			pagination: {
				page: pageNum,
				pageSize: size,
				total: count ?? paginatedData.length,
				totalPages,
				hasNextPage: hasMore,
				hasPreviousPage: pageNum > 1 || Boolean(cursorId),
			},
		};
	}

	async requestUndoMove(gameCode, playerColor) {
		const game = await this.getGame(gameCode);

		if (!game) throw new Error("Game not found");
		if (game.status !== "active") throw new Error("Cannot request undo on inactive game");
		if (game.wager_amount) throw new Error("Cannot request undo on wagered matches");
		if (!game.last_move) throw new Error("No moves to undo");

		const { data, error } = await supabase
			.from("games")
			.update({ undo_request: playerColor, undo_request_at: new Date().toISOString() })
			.eq("game_code", gameCode)
			.select()
			.single();

		if (error) throw error;
		return data;
	}

	async acceptUndoMove(gameCode, playerColor) {
		const game = await this.getGame(gameCode);

		if (!game) throw new Error("Game not found");
		if (game.status !== "active") throw new Error("Cannot accept undo on inactive game");
		if (game.wager_amount) throw new Error("Cannot accept undo on wagered matches");
		if (!game.undo_request) throw new Error("No undo request pending");
		if (game.undo_request === playerColor) throw new Error("Cannot accept your own undo request");
		if (!game.last_move) throw new Error("No moves to undo");

		const { data: moves, error: movesError } = await supabase
			.from("moves")
			.select("*")
			.eq("game_id", game.id)
			.order("move_number", { ascending: false })
			.limit(2);

		if (movesError) throw movesError;
		if (!moves || moves.length === 0) throw new Error("No moves found to undo");

		const moveToUndo = moves[0];
		const previousState = moves.length > 1 ? moves[1].board_state_after : chessEngine.initBoard();
		const previousTurn = moveToUndo.player === "white" ? "black" : "white";

		const { data: updatedGame, error: updateError } = await supabase
			.from("games")
			.update({
				board_state: previousState,
				current_turn: previousTurn,
				move_count: game.move_count - 1,
				last_move: moves.length > 1 ? {
					from: moves[1].from_position,
					to: moves[1].to_position,
					piece: moves[1].piece,
				} : null,
				in_check: false,
				undo_request: null,
				undo_request_at: null,
			})
			.eq("game_code", gameCode)
			.select()
			.single();

		if (updateError) throw updateError;

		await supabase.from("moves").delete().eq("id", moveToUndo.id);

		return updatedGame;
	}

	async rejectUndoMove(gameCode) {
		const { data, error } = await supabase
			.from("games")
			.update({ undo_request: null, undo_request_at: null })
			.eq("game_code", gameCode)
			.select()
			.single();

		if (error) throw error;
		return data;
	}

	/**
	 * Atomically claim a batch of expired waiting lobbies by transitioning
	 * their status from 'waiting' to 'expired' in a single UPDATE statement.
	 *
	 * This is the safe claim step for cleanupAbandonedLobbies:
	 *  - Only rows still in 'waiting' are matched, so a concurrent joinGame
	 *    that already moved a row to 'active' is never touched.
	 *  - Postgres serialises concurrent row-level writes, so two cron
	 *    instances running simultaneously cannot both claim the same row.
	 *  - Wagered lobbies get escrow_refund_status = 'none' to signal that a
	 *    refund is needed; unwagered lobbies leave it NULL.
	 *
	 * Returns the array of claimed game rows (id, game_code, wager_amount,
	 * escrow_status, escrow_refund_status) so the caller can drive the
	 * per-row refund phase without a second SELECT round-trip.
	 *
	 * @param {string} thresholdIso  - ISO timestamp; lobbies created before
	 *                                 this time are eligible for expiry.
	 * @param {number} [batchSize=100]
	 * @returns {Promise<Array>}     - claimed rows
	 */
	async claimExpiredWaitingLobbies(thresholdIso, batchSize = 100) {
		// Phase 1: find candidates (read-only; fast index scan on status+created_at)
		// Soft-deleted rows are never claimed (#471).
		let candidateQuery = supabase
			.from("games")
			.select("id, game_code, wager_amount, escrow_status, escrow_refund_status")
			.eq("status", "waiting")
			.lt("created_at", thresholdIso)
			.limit(batchSize);
		candidateQuery = applyNotDeleted(candidateQuery);
		const { data: candidates, error: fetchError } = await candidateQuery;

		if (fetchError) throw fetchError;
		if (!candidates?.length) return [];

		const ids = candidates.map((g) => g.id);

		// Phase 2: atomic claim — only rows still 'waiting' are updated.
		// Any row that became 'active' between Phase 1 and here is silently
		// skipped because its status no longer matches the WHERE clause.
		const { data: claimed, error: updateError } = await supabase
			.from("games")
			.update({
				status: "expired",
				// Mark wagered lobbies as needing a refund; unwagered stay null.
				escrow_refund_status: supabase.raw(
					"CASE WHEN wager_amount IS NOT NULL AND escrow_status = 'pending' THEN 'none' ELSE escrow_refund_status END",
				),
			})
			.eq("status", "waiting") // re-assert: only still-waiting rows
			.in("id", ids)
			.select("id, game_code, wager_amount, escrow_status, escrow_refund_status");

		if (updateError) throw updateError;
		return claimed || [];
	}

	/**
	 * Retrieve expired wagered lobbies whose refund has not yet succeeded.
	 * Used by cronService to retry lobbies whose previous refund attempt
	 * failed or whose cron process crashed between marking 'pending' and
	 * writing 'succeeded'.
	 *
	 * 'pending' rows (in-flight from a concurrent/crashed run) are included
	 * so they are eventually retried if the previous attempt never settled.
	 *
	 * @param {number} [batchSize=100]
	 * @returns {Promise<Array>}
	 */
	async getPendingLobbyRefunds(batchSize = 100) {
		let refundQuery = supabase
			.from("games")
			.select("id, game_code, wager_amount, escrow_status, escrow_refund_status")
			.eq("status", "expired")
			.eq("escrow_status", "pending")
			.in("escrow_refund_status", ["none", "failed", "pending"])
			.limit(batchSize);
		refundQuery = applyNotDeleted(refundQuery);
		const { data, error } = await refundQuery;

		if (error) throw error;
		return data || [];
	}

	/**
	 * Persist a refund attempt outcome for an expired lobby.
	 *
	 * @param {string} gameId
	 * @param {'pending'|'succeeded'|'failed'} refundStatus
	 * @param {string|null}  [txHash]
	 */
	async updateLobbyRefundStatus(gameId, refundStatus, txHash = null) {
		const patch = { escrow_refund_status: refundStatus };
		if (refundStatus === "succeeded") {
			patch.escrow_status = "refunded";
			if (txHash) patch.escrow_refund_tx = txHash;
		}
		const { error } = await supabase.from("games").update(patch).eq("id", gameId);
		if (error) throw error;
	}

	/**
	 * Soft-delete + retention helpers (#471).
	 * deleted_at covers `deletedAt`, is_archived covers `isArchived`.
	 */

	// Active (non-deleted, non-archived) games for lobbies / matchmaking.
	async findActiveGames({ status = null, limit = 30 } = {}) {
		let query = supabase
			.from("games")
			.select("id, game_code, status, created_at, updated_at, is_archived")
			.order("created_at", { ascending: false })
			.limit(limit);
		query = applyNotDeleted(query);
		if (typeof query.eq === "function") query = query.eq("is_archived", false);
		if (status) query = query.eq("status", status);
		const { data, error } = await query;
		if (error) throw error;
		return (data || []).filter((g) => !g.is_archived);
	}

	// Single-game lookup that hides soft-deleted rows by default (#471).
	async getGameByCode(gameCode, { includeDeleted = false } = {}) {
		let query = supabase.from("games").select("*").eq("game_code", gameCode);
		if (!includeDeleted) query = applyNotDeleted(query);
		const { data, error } = await query.single();
		if (error) throw error;
		if (data && data.deleted_at && !includeDeleted) throw new Error("Game not found");
		return data;
	}

	// Soft-delete a game without losing auditability.
	async softDeleteGame(gameCode) {
		const { data, error } = await supabase
			.from("games")
			.update({ deleted_at: new Date().toISOString() })
			.eq("game_code", gameCode)
			.select()
			.single();
		if (error) throw error;
		return data;
	}

	/**
	 * Weekly retention archival (#471): mark completed games older than
	 * `ageDays` (default 90) as archived. Active matches and soft-deleted
	 * rows are never touched; dispute exclusion (open player_flags) is
	 * enforced by the caller via `excludedGameIds` (cronService resolves
	 * open disputes and passes them in).
	 */
	async archiveStaleCompletedGames(cutoffIso, { excludedGameIds = [] } = {}) {
		let query = supabase
			.from("games")
			.select("id, game_code, status, updated_at")
			.in("status", ["finished", "completed"])
			.lt("updated_at", cutoffIso)
			.limit(1000);
		query = applyNotDeleted(query);
		if (typeof query.eq === "function") query = query.eq("is_archived", false);
		const { data: candidates, error } = await query;
		if (error) throw error;
		const excluded = new Set(excludedGameIds || []);
		const eligible = (candidates || []).filter((g) => !excluded.has(g.id) && !g.is_archived);
		if (eligible.length === 0) return { archived: 0, ids: [] };
		const ids = eligible.map((g) => g.id);
		const nowIso = new Date().toISOString();
		const { data: updated, error: updateError } = await supabase
			.from("games")
			.update({ is_archived: true, archival_status: "archived", archived_at: nowIso })
			.in("id", ids)
			.in("status", ["finished", "completed"])
			.select("id");
		if (updateError) throw updateError;
		return { archived: (updated || []).length, ids };
	}

	generateGameCode() {
		return Math.random().toString(36).substring(2, 8).toUpperCase();
	}

	/**
	 * Invokes stored procedure settle_game_transactionally via Supabase RPC (Issue #322)
	 * Executes game status update, match audit logging, and player stat counter increments in one ACID transaction.
	 */
	async settleGameTransactionally(gameId, winner, txHash, reason) {
		const { data, error } = await supabase.rpc("settle_game_transactionally", {
			p_game_id: gameId,
			p_winner: winner,
			p_tx_hash: txHash,
			p_reason: reason,
		});
		if (error) throw error;
		return data;
	}

	/**
	 * Bulk-inserts validated, already-played PGN games (Issue #436) as
	 * finished/archived records. Each entry is a validated game from
	 * `pgnService` (headers, final board, moves, result). Generates a unique
	 * game_code per row the same way `createGame` does.
	 */
	async batchImportGames(games) {
		if (!games || games.length === 0) return [];

		const rows = games.map((game) => {
			const resultTag = game.result;
			const winner = resultTag === "1-0" ? "white" : resultTag === "0-1" ? "black" : null;
			const isDraw = resultTag === "1/2-1/2";

			return {
				game_code: this.generateGameCode(),
				game_type: "chess",
				variant: "standard",
				board_state: game.finalBoard,
				current_turn: game.nextTurn,
				status: "finished",
				winner,
				is_draw: isDraw,
				move_count: game.moves.length,
				move_history: game.moves,
				end_reason: "imported",
				is_archived: true,
				archival_status: "archived",
			};
		});

		const { data, error } = await supabase.from("games").insert(rows).select("id, game_code");
		if (error) throw error;
		return data;
	}

	/**
	 * Queries completed, non-deleted head-to-head matches between two players (Issue #834).
	 * Evaluates both color permutations ordered by `ended_at DESC`.
	 */
	async getHeadToHeadMatches(playerA, playerB, limit = 10) {
		const safeLimit = Math.min(25, Math.max(1, Number.parseInt(limit, 10) || 10));
		const { data, error } = await supabase
			.from("games")
			.select(
				"id, game_code, player_white_address, player_black_address, winner, is_draw, wager_amount, move_count, ended_at, created_at, end_reason, variant, status",
			)
			.in("status", ["finished", "completed"])
			.is("deleted_at", null)
			.or(
				`and(player_white_address.eq.${playerA},player_black_address.eq.${playerB}),and(player_white_address.eq.${playerB},player_black_address.eq.${playerA})`,
			)
			.order("ended_at", { ascending: false, nullsFirst: false });

		if (error) throw error;
		const matches = Array.isArray(data) ? data : [];
		return {
			matches,
			recentMatches: matches.slice(0, safeLimit),
		};
	}
}

const gameModel = new GameModel();
// Expose the address validator for direct unit testing without changing the
// default export contract used across the codebase.
gameModel.assertValidStellarAddress = assertValidStellarAddress;
gameModel.ALLOWED_HISTORY_SORT_COLUMNS = ALLOWED_HISTORY_SORT_COLUMNS;
gameModel.MAX_HISTORY_PAGE = MAX_HISTORY_PAGE;
gameModel.MAX_HISTORY_PAGE_SIZE = MAX_HISTORY_PAGE_SIZE;
gameModel.DRAW_OFFER_TTL_MS = DRAW_OFFER_TTL_MS;
module.exports = gameModel;
