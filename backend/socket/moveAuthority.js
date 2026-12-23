const jwt = require("jsonwebtoken");
const { JWT_SECRET } = require("../middleware/authMiddleware");

/**
 * Verify a JWT presented over a socket connection.
 *
 * Mirrors the HTTP `requireAuth` middleware so socket and REST callers are held
 * to the same standard: a token must be a valid, unexpired JWT signed with the
 * server secret. Returns the decoded claims (`{ address, ... }`) on success or
 * `null` on any failure. Never throws.
 *
 * @param {string} token - Raw JWT string supplied by the client.
 * @returns {object|null} Decoded claims, or null if the token is missing/invalid.
 */
function verifySocketToken(token) {
	if (!token || typeof token !== "string") return null;
	try {
		const decoded = jwt.verify(token, JWT_SECRET);
		return { address: decoded.address || decoded.sub, ...decoded };
	} catch (err) {
		return null;
	}
}

/**
 * Resolve which player color a wallet address is entitled to in a game.
 *
 * The mapping is derived from server-owned game state, never from client input,
 * so a spectator or attacker cannot claim a color they do not own.
 *
 * @param {object} game - Game record with player_white_address/player_black_address.
 * @param {string} address - Authenticated wallet address.
 * @returns {"white"|"black"|null} The owned color, or null for a spectator.
 */
function resolvePlayerColor(game, address) {
	if (!game || !address) return null;
	if (game.player_white_address === address) return "white";
	if (game.player_black_address === address) return "black";
	return null;
}

/**
 * Server-authoritative gate for a move emitted over a socket.
 *
 * `socketColor` must be the color previously *verified* and bound to the socket
 * on join (null for spectators). This rejects socket injection and client-side
 * move spoofing: spectators cannot move, moves are refused unless the game is
 * active, and a player cannot move out of turn.
 *
 * @param {object} game - Current game record (with status and current_turn).
 * @param {"white"|"black"|null} socketColor - Verified color bound to the socket.
 * @returns {{ ok: boolean, code?: string, message?: string }}
 */
function authorizeMove(game, socketColor) {
	if (!game) {
		return { ok: false, code: "game-not-found", message: "Game not found" };
	}
	if (!socketColor) {
		return {
			ok: false,
			code: "not-a-player",
			message: "Only authenticated players of this game may make moves",
		};
	}
	if (game.status !== "active") {
		return { ok: false, code: "game-not-active", message: "Game is not active" };
	}
	if (game.current_turn !== socketColor) {
		return { ok: false, code: "not-your-turn", message: "It is not your turn" };
	}
	return { ok: true };
}

/** gameCode -> promise that settles when the latest queued move task is done */
const moveQueues = new Map();

/**
 * Run `task` after every earlier move task for the same game has settled, so
 * the read, authorize and write steps of two moves can never interleave. Tasks
 * for different games stay concurrent. The queue is per process.
 *
 * @template T
 * @param {string} gameCode
 * @param {() => Promise<T>} task
 * @returns {Promise<T>}
 */
function runSerializedMove(gameCode, task) {
	const result = (moveQueues.get(gameCode) || Promise.resolve()).then(task);
	const tail = result.catch(() => {}).then(() => {
		if (moveQueues.get(gameCode) === tail) moveQueues.delete(gameCode);
	});
	moveQueues.set(gameCode, tail);
	return result;
}

/**
 * Pure decision step for a socket disconnect during an active game (Issue #434).
 *
 * Returns whether an auto-forfeit grace timer should be started for the
 * player's seat, without starting it or touching any socket/io state itself,
 * so the caller (server.js) can start the timer atomically with its own
 * presence broadcast.
 *
 * @param {object} deps - { gameModel }
 * @param {string} gameCode
 * @param {"white"|"black"} playerColor
 * @returns {Promise<{ shouldStartGrace: boolean, game?: object }>}
 */
async function handleDisconnect(deps, gameCode, playerColor) {
	const { gameModel } = deps;
	if (!gameCode || !playerColor) return { shouldStartGrace: false };

	let game;
	try {
		game = await gameModel.getGame(gameCode);
	} catch (err) {
		return { shouldStartGrace: false };
	}

	if (!game || game.status !== "active") {
		return { shouldStartGrace: false, game };
	}

	return { shouldStartGrace: true, game };
}

/**
 * Pure reconnect-authorization step shared by the socket layer (Issue #434).
 *
 * Verifies the caller actually owns a seat in the game, cancels any pending
 * auto-forfeit grace timer for that seat (so it cannot race the reconnect and
 * forfeit a player who reconnected in time), and returns the resolved color.
 * Does not touch socket.io room membership or presence maps directly -- the
 * caller owns that state and performs the actual join/broadcast.
 *
 * @param {object} deps - { gameModel, timerService, sessionService? }
 * @param {string} gameCode
 * @param {string} walletAddress - Authenticated wallet address of the caller.
 * @returns {Promise<{ ok: boolean, code?: string, message?: string, game?: object, playerColor?: "white"|"black" }>}
 */
async function handleReconnect(deps, gameCode, walletAddress) {
	const { gameModel, timerService } = deps;

	let game;
	try {
		game = await gameModel.getGame(gameCode);
	} catch (err) {
		return { ok: false, code: "game-not-found", message: "Game not found" };
	}
	if (!game) {
		return { ok: false, code: "game-not-found", message: "Game not found" };
	}

	const playerColor = resolvePlayerColor(game, walletAddress);
	if (!playerColor) {
		return { ok: false, code: "not-a-player", message: "You are not part of this game" };
	}

	if (game.status !== "active") {
		return {
			ok: false,
			code: "game-not-active",
			message: `Cannot reconnect to ${game.status} game`,
		};
	}

	// Cancel the pending auto-forfeit grace timer now that the player is
	// provably back, before any further await lets it race against firing.
	timerService.cancelReconnectGrace(gameCode, playerColor);
	// Also clear the address-keyed disconnection grace (Issue #580) when provided.
	if (deps.sessionService) {
		deps.sessionService.cancelDisconnectionGrace(gameCode, walletAddress);
	}

	return { ok: true, game, playerColor };
}

/**
 * Assembles the authoritative state-reconciliation payload for a reconnecting
 * client (Issue #434): the moves it missed since `lastKnownMoveIndex`, the
 * live server clock (recomputed from server timestamps, never cached), and
 * enough match state for the client to resynchronize its local chess.js board
 * without waiting for the next `game-update` broadcast.
 *
 * `lastKnownMoveIndex` is compared against each move's `move_number`, the
 * same monotonic per-game sequence number already assigned when a move is
 * recorded, so no separate counter is needed to track "moveSeq".
 *
 * @param {object} deps - { gameController, timerService, chessEngine }
 * @param {string} gameCode
 * @param {number} lastKnownMoveIndex - Highest move_number the client has already applied (-1 = none).
 * @param {"white"|"black"|null} viewerColor - Used to mask variants like fog-of-war/blindfold.
 * @returns {Promise<object|null>} Reconciliation payload, or null if the game doesn't exist.
 */
async function reconcileGameState(deps, gameCode, lastKnownMoveIndex, viewerColor) {
	const { gameController, timerService, chessEngine } = deps;

	const snapshot = await gameController.getGameStateSnapshot(gameCode);
	if (!snapshot || !snapshot.game) return null;

	const { game, moves } = snapshot;
	const missedMoves = moves
		.filter((m) => m.move_number > lastKnownMoveIndex)
		.map((m) => ({
			moveSeq: m.move_number,
			from: m.from_position,
			to: m.to_position,
			piece: m.piece,
			promotion: m.promotion || null,
		}));

	const clocks = timerService.getPreciseClocks(gameCode);
	const isMasked = ["blindfold", "fog_of_war"].includes(game.variant || game.game_type);
	const fen =
		isMasked && viewerColor && chessEngine
			? chessEngine.generateFogOfWarFen(game.board_state, viewerColor, game.current_turn)
			: game.board_state;

	return {
		gameId: gameCode,
		fen,
		currentTurn: game.current_turn,
		status: game.status,
		lastMoveSeq: moves.length > 0 ? moves[moves.length - 1].move_number : -1,
		missedMoves,
		whiteTimeMs: clocks ? clocks.whiteMs : null,
		blackTimeMs: clocks ? clocks.blackMs : null,
		incrementMs: clocks ? clocks.incrementMs : null,
		drawOfferedBy: game.draw_offer || null,
		inCheck: game.in_check || false,
		lastMove: game.last_move || null,
	};
}

/**
 * WebSocket event emission helper for queue expansion updates (Issue #552).
 * Emits `QUEUE_EXPANDED` to the client when a matchmaking ticket's wait time
 * reaches an expansion threshold (15s, 30s, 45s).
 *
 * @param {object} io - Socket.io server instance or socket
 * @param {object} payload - { socketId, userId, ticketId, elapsedSeconds, searchRadius, thresholdSeconds }
 * @returns {boolean} true if emitted, false otherwise
 */
function emitQueueExpanded(io, payload) {
	if (!io || !payload) return false;
	const eventPayload = {
		userId: payload.userId,
		ticketId: payload.ticketId || null,
		elapsedSeconds: payload.elapsedSeconds,
		searchRadius: payload.searchRadius,
		thresholdSeconds: payload.thresholdSeconds,
		message: "Widening search parameters...",
	};

	if (payload.socketId && typeof io.to === "function") {
		io.to(payload.socketId).emit("QUEUE_EXPANDED", eventPayload);
		return true;
	} else if (typeof io.emit === "function") {
		io.emit("QUEUE_EXPANDED", eventPayload);
		return true;
	}
	return false;
}

/**
 * In-memory move submission timestamp tracking (Issue #553).
 * Captures the authoritative server timestamp (ms) per move submission.
 */
const moveSubmissionTimestamps = new Map();

/**
 * Record millisecond timestamp for a move submission.
 * @param {string} gameCode
 * @param {string} color
 * @param {number} [timestampMs=Date.now()]
 * @returns {number} recorded timestamp in ms
 */
function recordMoveSubmissionTimestamp(gameCode, color, timestampMs = Date.now()) {
	if (!gameCode || !color) return timestampMs;
	const key = `${gameCode}:${color}`;
	if (!moveSubmissionTimestamps.has(key)) {
		moveSubmissionTimestamps.set(key, []);
	}
	const timestamps = moveSubmissionTimestamps.get(key);
	timestamps.push(timestampMs);
	return timestampMs;
}

/**
 * Retrieve recorded move submission timestamps.
 * @param {string} gameCode
 * @param {string} color
 * @returns {Array<number>}
 */
function getMoveSubmissionTimestamps(gameCode, color) {
	const key = `${gameCode}:${color}`;
	return moveSubmissionTimestamps.get(key) || [];
}

/**
 * Clear recorded timestamps for a game.
 * @param {string} gameCode
 */
function clearMoveSubmissionTimestamps(gameCode) {
	if (!gameCode) return;
	for (const key of moveSubmissionTimestamps.keys()) {
		if (key.startsWith(`${gameCode}:`)) {
			moveSubmissionTimestamps.delete(key);
		}
	}
}

/**
 * Move timing burst and premove validation (Issue #583).
 *
 * Per-game state tracks when the previous move landed on the board and which
 * premoves a player registered ahead of time. A non-premove submission arriving
 * within MOVE_BURST_MIN_DELTA_MS of the previous move is treated as automated
 * burst abuse. A submission flagged as a premove is only honoured when that
 * player registered it before the previous move landed, which stops clients
 * from forging the flag to skip the burst check.
 */
const MOVE_BURST_MIN_DELTA_MS = 40;
const PREMOVE_MIN_TURN_MS = 10;
const RATE_LIMITED_MOVE_BURST = "RATE_LIMITED_MOVE_BURST";
const INVALID_PREMOVE = "INVALID_PREMOVE";

/** gameCode -> { lastMoveTimestamp: number|null, pendingPremoves: Map<color, { registeredAt: number }> } */
const moveTimingState = new Map();

function getTimingState(gameCode) {
	let state = moveTimingState.get(gameCode);
	if (!state) {
		state = { lastMoveTimestamp: null, pendingPremoves: new Map() };
		moveTimingState.set(gameCode, state);
	}
	return state;
}

/**
 * Register that a player queued a premove. Registration time is server-side so
 * clients cannot backdate it.
 *
 * @param {string} gameCode
 * @param {"white"|"black"} color
 * @param {number} [now=Date.now()]
 * @returns {boolean} true if recorded
 */
function registerPremove(gameCode, color, now = Date.now()) {
	if (!gameCode || !color) return false;
	getTimingState(gameCode).pendingPremoves.set(color, { registeredAt: now });
	return true;
}

/**
 * Validate the timing of a move submission without mutating state.
 *
 * @param {string} gameCode
 * @param {"white"|"black"} color
 * @param {{ isPremove?: boolean, now?: number }} [opts]
 * @returns {{ ok: boolean, code?: string, deltaMs: number|null, effectiveDeltaMs?: number, isPremove: boolean }}
 */
function checkMoveTiming(gameCode, color, { isPremove = false, now = Date.now() } = {}) {
	const state = moveTimingState.get(gameCode);
	const last = state ? state.lastMoveTimestamp : null;
	const deltaMs = last === null ? null : now - last;

	if (isPremove) {
		const record = state ? state.pendingPremoves.get(color) : undefined;
		// A premove is only legitimate if it was registered before the previous
		// move landed. A missing or late registration means the flag is forged.
		if (!record || last === null || !(record.registeredAt < last)) {
			return { ok: false, code: INVALID_PREMOVE, deltaMs, isPremove: true };
		}
		return {
			ok: true,
			deltaMs,
			effectiveDeltaMs: Math.max(deltaMs, PREMOVE_MIN_TURN_MS),
			isPremove: true,
		};
	}

	if (deltaMs !== null && deltaMs < MOVE_BURST_MIN_DELTA_MS) {
		return { ok: false, code: RATE_LIMITED_MOVE_BURST, deltaMs, isPremove: false };
	}
	return { ok: true, deltaMs, effectiveDeltaMs: deltaMs, isPremove: false };
}

/**
 * Record that a move completed on the board and consume the mover's premove.
 *
 * @param {string} gameCode
 * @param {"white"|"black"} color - Color that just moved.
 * @param {number} [now=Date.now()]
 */
function recordMoveCompleted(gameCode, color, now = Date.now()) {
	if (!gameCode) return;
	const state = getTimingState(gameCode);
	state.lastMoveTimestamp = now;
	if (color) state.pendingPremoves.delete(color);
}

/**
 * Drop timing state for a game (call when it ends).
 * @param {string} gameCode
 */
function clearMoveTimingState(gameCode) {
	if (gameCode) moveTimingState.delete(gameCode);
}

/**
 * Server-authoritative premove queue (Issue #890).
 *
 * A player may queue one conditional move while it is the opponent's turn.
 * The queue lives in Redis (`game:${gameCode}:premove:${color}`) so every
 * node behind the Socket.IO adapter sees it, with an in-memory fallback for
 * single-node deployments and tests. The instant the opponent's move commits,
 * `tryExecutePremove` re-validates the queued move against the new board and
 * either plays it in the same server tick (no client round-trip) or discards
 * it without touching game state.
 */
const PREMOVE_TTL_SECONDS = 60 * 60;
const PREMOVE_CANCELLED = "premove_cancelled";

/** gameCode:color -> premove (fallback store when Redis is unavailable) */
const memoryPremoves = new Map();

function premoveKey(gameCode, color) {
	return `game:${gameCode}:premove:${color}`;
}

function resolveRedis(deps) {
	if (deps && Object.prototype.hasOwnProperty.call(deps, "redis")) return deps.redis || null;
	try {
		return require("../config/redis").getRedisClient();
	} catch (_) {
		return null;
	}
}

const SQUARE_RE = /^[a-h][1-8]$/;

/**
 * Normalize a square given either as algebraic ("e4") or as [row, col] with
 * row 0 = rank 8 (the engine's board orientation).
 * @returns {[number, number]|null}
 */
function toBoardSquare(square) {
	if (typeof square === "string" && SQUARE_RE.test(square)) {
		return [8 - Number(square[1]), square.charCodeAt(0) - 97];
	}
	if (
		Array.isArray(square) &&
		square.length === 2 &&
		square.every((n) => Number.isInteger(n) && n >= 0 && n <= 7)
	) {
		return [square[0], square[1]];
	}
	return null;
}

/**
 * Queue a conditional premove for `color`. Only the player whose turn it is
 * NOT may queue one; a new registration replaces any previous premove.
 *
 * @param {object} deps - { redis? }
 * @param {string} gameCode
 * @param {object} game - Current game record (status/current_turn).
 * @param {"white"|"black"} color - Verified color bound to the socket.
 * @param {{ from: string|number[], to: string|number[], promotion?: string|null }} move
 * @param {number} [now=Date.now()]
 * @returns {Promise<{ ok: boolean, code?: string, premove?: object }>}
 */
async function queuePremove(deps, gameCode, game, color, move, now = Date.now()) {
	if (!gameCode || !game) return { ok: false, code: "game-not-found" };
	if (!color) return { ok: false, code: "not-a-player" };
	if (game.status !== "active") return { ok: false, code: "game-not-active" };
	if (game.current_turn === color) return { ok: false, code: "your-turn" };

	const from = toBoardSquare(move && move.from);
	const to = toBoardSquare(move && move.to);
	if (!from || !to || (from[0] === to[0] && from[1] === to[1])) {
		return { ok: false, code: "invalid-premove" };
	}

	const premove = {
		from,
		to,
		promotion: move.promotion ? String(move.promotion).toLowerCase() : null,
		registeredAt: now,
	};

	const redis = resolveRedis(deps);
	let stored = false;
	if (redis && typeof redis.set === "function") {
		try {
			await redis.set(premoveKey(gameCode, color), JSON.stringify(premove), "EX", PREMOVE_TTL_SECONDS);
			stored = true;
		} catch (_) {
			stored = false;
		}
	}
	if (!stored) memoryPremoves.set(premoveKey(gameCode, color), premove);

	// Keep the #583 timing gate in sync: a client-flagged premove is only
	// honoured if it was registered before the opponent's move landed.
	registerPremove(gameCode, color, now);
	return { ok: true, premove };
}

/**
 * Read the queued premove for a color, if any.
 * @returns {Promise<object|null>}
 */
async function getQueuedPremove(deps, gameCode, color) {
	if (!gameCode || !color) return null;
	const key = premoveKey(gameCode, color);
	const redis = resolveRedis(deps);
	if (redis && typeof redis.get === "function") {
		try {
			const raw = await redis.get(key);
			if (raw) return JSON.parse(raw);
		} catch (_) {
			// fall through to the in-memory store
		}
	}
	return memoryPremoves.get(key) || null;
}

/**
 * Remove a queued premove (explicit cancel, execution, or discard).
 * @returns {Promise<boolean>} true if a premove existed
 */
async function cancelPremove(deps, gameCode, color) {
	if (!gameCode || !color) return false;
	const key = premoveKey(gameCode, color);
	let existed = memoryPremoves.delete(key);
	const redis = resolveRedis(deps);
	if (redis && typeof redis.del === "function") {
		try {
			existed = (await redis.del(key)) > 0 || existed;
		} catch (_) {
			// ignore: the TTL expires a stranded key
		}
	}
	const state = moveTimingState.get(gameCode);
	if (state) state.pendingPremoves.delete(color);
	return existed;
}

/** Drop every queued premove for a game (call when it ends). */
async function clearPremoves(deps, gameCode) {
	await Promise.all([cancelPremove(deps, gameCode, "white"), cancelPremove(deps, gameCode, "black")]);
}

/**
 * Validate and, if still legal, play the queued premove for `color` on the
 * board produced by the opponent's move. The premove is always consumed: a
 * legal one is executed, an illegal one (e.g. it leaves the king in check, or
 * the piece was captured) is discarded and game state is left untouched.
 *
 * @param {object} deps - { gameModel, chessEngine, redis? }
 * @param {string} gameCode
 * @param {"white"|"black"} color - Player now to move.
 * @param {object} [queued] - Premove already read via getQueuedPremove.
 * @returns {Promise<{ executed: boolean, reason?: string, game?: object, premove?: object }>}
 */
async function tryExecutePremove(deps, gameCode, color, queued) {
	const { gameModel, chessEngine } = deps;
	const premove = queued || (await getQueuedPremove(deps, gameCode, color));
	if (!premove) return { executed: false, reason: "no-premove" };

	// Consume first so a concurrent commit cannot replay the same premove.
	await cancelPremove(deps, gameCode, color);

	let game;
	try {
		game = await gameModel.getGame(gameCode);
	} catch (_) {
		return { executed: false, reason: "game-not-found", premove };
	}
	if (!game || game.status !== "active") return { executed: false, reason: "game-not-active", premove };
	if (game.current_turn !== color) return { executed: false, reason: "not-your-turn", premove };

	const board = game.board_state;
	const piece = Array.isArray(board) ? board[premove.from[0]]?.[premove.from[1]] : null;
	const ownsPiece =
		piece &&
		piece !== "." &&
		(color === "white" ? piece === piece.toUpperCase() : piece === piece.toLowerCase());
	if (!ownsPiece) return { executed: false, reason: "illegal-premove", premove };

	if (chessEngine && typeof chessEngine.isValidVariantMove === "function") {
		const validation = chessEngine.isValidVariantMove(
			board,
			premove.from,
			premove.to,
			color,
			game.variant || game.game_type,
			game.last_move
		);
		if (!validation || !validation.valid) return { executed: false, reason: "illegal-premove", premove };
	}

	// Auto-queen a premoved promotion when the client did not specify a piece.
	const isPromotion =
		piece.toLowerCase() === "p" && (premove.to[0] === 0 || premove.to[0] === 7);
	const promotion = isPromotion ? premove.promotion || "q" : premove.promotion || null;

	try {
		const updated = await gameModel.makeMove(gameCode, premove.from, premove.to, promotion);
		return { executed: true, game: updated, premove };
	} catch (err) {
		return { executed: false, reason: "illegal-premove", premove, error: err.message };
	}
}

module.exports = {
	verifySocketToken,
	resolvePlayerColor,
	authorizeMove,
	runSerializedMove,
	handleDisconnect,
	handleReconnect,
	reconcileGameState,
	emitQueueExpanded,
	recordMoveSubmissionTimestamp,
	getMoveSubmissionTimestamps,
	clearMoveSubmissionTimestamps,
	MOVE_BURST_MIN_DELTA_MS,
	PREMOVE_MIN_TURN_MS,
	RATE_LIMITED_MOVE_BURST,
	INVALID_PREMOVE,
	registerPremove,
	checkMoveTiming,
	recordMoveCompleted,
	clearMoveTimingState,
	PREMOVE_TTL_SECONDS,
	PREMOVE_CANCELLED,
	premoveKey,
	toBoardSquare,
	queuePremove,
	getQueuedPremove,
	cancelPremove,
	clearPremoves,
	tryExecutePremove,
};
