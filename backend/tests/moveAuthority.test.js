process.env.JWT_SECRET = "test-secret";

const jwt = require("jsonwebtoken");
const {
	verifySocketToken,
	resolvePlayerColor,
	authorizeMove,
	handleDisconnect,
	handleReconnect,
	reconcileGameState,
} = require("../socket/moveAuthority");

const WHITE = "GWHITEADDRESS";
const BLACK = "GBLACKADDRESS";

function tokenFor(address, opts = {}) {
	return jwt.sign({ address }, "test-secret", opts);
}

const activeGame = {
	status: "active",
	current_turn: "white",
	player_white_address: WHITE,
	player_black_address: BLACK,
};

describe("verifySocketToken", () => {
	it("returns claims for a valid token", () => {
		const claims = verifySocketToken(tokenFor(WHITE));
		expect(claims).toMatchObject({ address: WHITE });
	});

	it("returns null for a missing token", () => {
		expect(verifySocketToken(undefined)).toBeNull();
		expect(verifySocketToken(null)).toBeNull();
		expect(verifySocketToken("")).toBeNull();
	});

	it("returns null for a token signed with the wrong secret (forgery)", () => {
		const forged = jwt.sign({ address: WHITE }, "attacker-secret");
		expect(verifySocketToken(forged)).toBeNull();
	});

	it("returns null for an expired token", () => {
		const expired = tokenFor(WHITE, { expiresIn: -10 });
		expect(verifySocketToken(expired)).toBeNull();
	});
});

describe("resolvePlayerColor", () => {
	it("maps the registered wallet to its color", () => {
		expect(resolvePlayerColor(activeGame, WHITE)).toBe("white");
		expect(resolvePlayerColor(activeGame, BLACK)).toBe("black");
	});

	it("returns null for a wallet that is not a player (spectator)", () => {
		expect(resolvePlayerColor(activeGame, "GRANDOMSPECTATOR")).toBeNull();
	});

	it("returns null on missing input", () => {
		expect(resolvePlayerColor(null, WHITE)).toBeNull();
		expect(resolvePlayerColor(activeGame, null)).toBeNull();
	});
});

describe("authorizeMove", () => {
	it("allows the player whose turn it is", () => {
		expect(authorizeMove(activeGame, "white")).toEqual({ ok: true });
	});

	it("rejects a spectator (no bound color) - blocks socket injection", () => {
		const res = authorizeMove(activeGame, null);
		expect(res.ok).toBe(false);
		expect(res.code).toBe("not-a-player");
	});

	it("rejects a move made out of turn - blocks move spoofing", () => {
		const res = authorizeMove(activeGame, "black");
		expect(res.ok).toBe(false);
		expect(res.code).toBe("not-your-turn");
	});

	it("rejects moves when the game is not active", () => {
		const res = authorizeMove({ ...activeGame, status: "finished" }, "white");
		expect(res.ok).toBe(false);
		expect(res.code).toBe("game-not-active");
	});

	it("rejects when the game is missing", () => {
		const res = authorizeMove(null, "white");
		expect(res.ok).toBe(false);
		expect(res.code).toBe("game-not-found");
	});
});

describe("exploit simulation: forged color binding", () => {
	it("does not grant a color to a spectator presenting a valid token for a game they are not in", () => {
		// A spectator authenticates with their own (valid) token, then tries to
		// join as white. resolvePlayerColor derives the color from server-owned
		// game state, so the spectator resolves to null and is never bound.
		const claims = verifySocketToken(tokenFor("GSPECTATOR"));
		expect(claims).not.toBeNull();
		const boundColor = resolvePlayerColor(activeGame, claims.address);
		expect(boundColor).toBeNull();
		// With no bound color, any move they emit is rejected.
		expect(authorizeMove(activeGame, boundColor).ok).toBe(false);
	});
});

// ---------------------------------------------------------------------------
// Issue #434: adaptive reconnect / state-reconciliation helpers
// ---------------------------------------------------------------------------

describe("handleDisconnect", () => {
	it("starts the grace period for a disconnect during an active game", async () => {
		const gameModel = { getGame: jest.fn().mockResolvedValue(activeGame) };
		const result = await handleDisconnect({ gameModel }, "GAME1", "white");
		expect(result).toEqual({ shouldStartGrace: true, game: activeGame });
	});

	it("does not start the grace period when the game is not active", async () => {
		const finishedGame = { ...activeGame, status: "finished" };
		const gameModel = { getGame: jest.fn().mockResolvedValue(finishedGame) };
		const result = await handleDisconnect({ gameModel }, "GAME1", "white");
		expect(result.shouldStartGrace).toBe(false);
	});

	it("does not start the grace period when the game cannot be found", async () => {
		const gameModel = { getGame: jest.fn().mockRejectedValue(new Error("not found")) };
		const result = await handleDisconnect({ gameModel }, "GAME1", "white");
		expect(result).toEqual({ shouldStartGrace: false });
	});

	it("is a no-op when gameCode or playerColor is missing", async () => {
		const gameModel = { getGame: jest.fn() };
		expect(await handleDisconnect({ gameModel }, null, "white")).toEqual({ shouldStartGrace: false });
		expect(await handleDisconnect({ gameModel }, "GAME1", null)).toEqual({ shouldStartGrace: false });
		expect(gameModel.getGame).not.toHaveBeenCalled();
	});
});

describe("handleReconnect", () => {
	it("authorizes a registered player and cancels their pending grace timer", async () => {
		const gameModel = { getGame: jest.fn().mockResolvedValue(activeGame) };
		const timerService = { cancelReconnectGrace: jest.fn() };

		const result = await handleReconnect({ gameModel, timerService }, "GAME1", WHITE);

		expect(result).toEqual({ ok: true, game: activeGame, playerColor: "white" });
		expect(timerService.cancelReconnectGrace).toHaveBeenCalledWith("GAME1", "white");
	});

	it("rejects a wallet that is not a participant in the game", async () => {
		const gameModel = { getGame: jest.fn().mockResolvedValue(activeGame) };
		const timerService = { cancelReconnectGrace: jest.fn() };

		const result = await handleReconnect({ gameModel, timerService }, "GAME1", "GOUTSIDER");

		expect(result.ok).toBe(false);
		expect(result.code).toBe("not-a-player");
		expect(timerService.cancelReconnectGrace).not.toHaveBeenCalled();
	});

	it("rejects reconnecting to a non-active game", async () => {
		const finishedGame = { ...activeGame, status: "finished" };
		const gameModel = { getGame: jest.fn().mockResolvedValue(finishedGame) };
		const timerService = { cancelReconnectGrace: jest.fn() };

		const result = await handleReconnect({ gameModel, timerService }, "GAME1", WHITE);

		expect(result.ok).toBe(false);
		expect(result.code).toBe("game-not-active");
	});

	it("rejects when the game cannot be found", async () => {
		const gameModel = { getGame: jest.fn().mockRejectedValue(new Error("not found")) };
		const timerService = { cancelReconnectGrace: jest.fn() };

		const result = await handleReconnect({ gameModel, timerService }, "MISSING", WHITE);

		expect(result).toEqual({ ok: false, code: "game-not-found", message: "Game not found" });
	});
});

describe("reconcileGameState", () => {
	const game = {
		...activeGame,
		board_state: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
		draw_offer: null,
		in_check: false,
		last_move: { from: "e2", to: "e4" },
	};
	const moves = [
		{ move_number: 0, from_position: "e2", to_position: "e4", piece: "p", promotion: null },
		{ move_number: 1, from_position: "e7", to_position: "e5", piece: "p", promotion: null },
		{ move_number: 2, from_position: "g1", to_position: "f3", piece: "n", promotion: null },
	];

	it("returns null when the game does not exist", async () => {
		const gameController = { getGameStateSnapshot: jest.fn().mockResolvedValue(null) };
		const timerService = { getPreciseClocks: jest.fn() };

		const result = await reconcileGameState({ gameController, timerService }, "MISSING", -1, "white");
		expect(result).toBeNull();
	});

	it("returns only the moves after lastKnownMoveIndex, tagged with their moveSeq", async () => {
		const gameController = { getGameStateSnapshot: jest.fn().mockResolvedValue({ game, moves }) };
		const timerService = {
			getPreciseClocks: jest.fn().mockReturnValue({ whiteMs: 59000, blackMs: 60000, incrementMs: 0, preset: "rapid" }),
		};

		const result = await reconcileGameState({ gameController, timerService }, "GAME1", 0, "white");

		expect(result.missedMoves).toEqual([
			{ moveSeq: 1, from: "e7", to: "e5", piece: "p", promotion: null },
			{ moveSeq: 2, from: "g1", to: "f3", piece: "n", promotion: null },
		]);
		expect(result.lastMoveSeq).toBe(2);
		expect(result.whiteTimeMs).toBe(59000);
		expect(result.blackTimeMs).toBe(60000);
		expect(result.currentTurn).toBe("white");
		expect(result.fen).toBe(game.board_state);
	});

	it("returns the full move list when the client reports no known moves", async () => {
		const gameController = { getGameStateSnapshot: jest.fn().mockResolvedValue({ game, moves }) };
		const timerService = { getPreciseClocks: jest.fn().mockReturnValue(null) };

		const result = await reconcileGameState({ gameController, timerService }, "GAME1", -1, "white");

		expect(result.missedMoves).toHaveLength(3);
		expect(result.whiteTimeMs).toBeNull();
		expect(result.blackTimeMs).toBeNull();
	});

	it("returns no missed moves and the correct lastMoveSeq when fully caught up", async () => {
		const gameController = { getGameStateSnapshot: jest.fn().mockResolvedValue({ game, moves }) };
		const timerService = { getPreciseClocks: jest.fn().mockReturnValue(null) };

		const result = await reconcileGameState({ gameController, timerService }, "GAME1", 2, "white");

		expect(result.missedMoves).toEqual([]);
		expect(result.lastMoveSeq).toBe(2);
	});

	it("masks the FEN for fog-of-war/blindfold variants via chessEngine", async () => {
		const maskedGame = { ...game, variant: "fog_of_war" };
		const gameController = { getGameStateSnapshot: jest.fn().mockResolvedValue({ game: maskedGame, moves: [] }) };
		const timerService = { getPreciseClocks: jest.fn().mockReturnValue(null) };
		const chessEngine = { generateFogOfWarFen: jest.fn().mockReturnValue("MASKED_FEN") };

		const result = await reconcileGameState({ gameController, timerService, chessEngine }, "GAME1", -1, "white");

		expect(chessEngine.generateFogOfWarFen).toHaveBeenCalledWith(maskedGame.board_state, "white", maskedGame.current_turn);
		expect(result.fen).toBe("MASKED_FEN");
	});
});

describe("server-authoritative premove queue (Issue #890)", () => {
	const chessEngine = require("../services/chessEngine");
	const {
		queuePremove,
		getQueuedPremove,
		cancelPremove,
		tryExecutePremove,
		toBoardSquare,
		premoveKey,
		checkMoveTiming,
		recordMoveCompleted,
		clearMoveTimingState,
	} = require("../socket/moveAuthority");

	function startingBoard() {
		return [
			["r", "n", "b", "q", "k", "b", "n", "r"],
			["p", "p", "p", "p", "p", "p", "p", "p"],
			[".", ".", ".", ".", ".", ".", ".", "."],
			[".", ".", ".", ".", ".", ".", ".", "."],
			[".", ".", ".", ".", ".", ".", ".", "."],
			[".", ".", ".", ".", ".", ".", ".", "."],
			["P", "P", "P", "P", "P", "P", "P", "P"],
			["R", "N", "B", "Q", "K", "B", "N", "R"],
		];
	}

	function createFakeRedis() {
		const store = new Map();
		return {
			store,
			set: jest.fn(async (key, value) => {
				store.set(key, value);
				return "OK";
			}),
			get: jest.fn(async (key) => store.get(key) ?? null),
			del: jest.fn(async (key) => (store.delete(key) ? 1 : 0)),
		};
	}

	function createGameModel(game) {
		const state = { game };
		return {
			state,
			getGame: jest.fn(async () => state.game),
			makeMove: jest.fn(async (code, from, to, promotion) => {
				const board = state.game.board_state.map((row) => [...row]);
				const piece = board[from[0]][from[1]];
				board[to[0]][to[1]] = promotion ? (piece === piece.toUpperCase() ? promotion.toUpperCase() : promotion) : piece;
				board[from[0]][from[1]] = ".";
				state.game = {
					...state.game,
					board_state: board,
					current_turn: state.game.current_turn === "white" ? "black" : "white",
					last_move: { from, to, piece },
				};
				return state.game;
			}),
		};
	}

	const CODE = "PREMOVE1";

	it("normalizes algebraic and [row, col] squares", () => {
		expect(toBoardSquare("e4")).toEqual([4, 4]);
		expect(toBoardSquare("a8")).toEqual([0, 0]);
		expect(toBoardSquare([6, 4])).toEqual([6, 4]);
		expect(toBoardSquare("z9")).toBeNull();
		expect(toBoardSquare([8, 0])).toBeNull();
	});

	it("stores a premove in Redis under game:<code>:premove:<color>", async () => {
		const redis = createFakeRedis();
		const game = { status: "active", current_turn: "white", board_state: startingBoard() };
		const result = await queuePremove({ redis }, CODE, game, "black", { from: "e7", to: "e5" });

		expect(result.ok).toBe(true);
		expect(redis.set).toHaveBeenCalledWith(premoveKey(CODE, "black"), expect.any(String), "EX", expect.any(Number));
		expect(await getQueuedPremove({ redis }, CODE, "black")).toMatchObject({ from: [1, 4], to: [3, 4] });
	});

	it("falls back to in-memory storage without Redis", async () => {
		const game = { status: "active", current_turn: "white", board_state: startingBoard() };
		await queuePremove({ redis: null }, "MEM1", game, "black", { from: "d7", to: "d5" });
		expect(await getQueuedPremove({ redis: null }, "MEM1", "black")).toMatchObject({ from: [1, 3], to: [3, 3] });
		await cancelPremove({ redis: null }, "MEM1", "black");
	});

	it("refuses a premove from the player whose turn it is", async () => {
		const game = { status: "active", current_turn: "white", board_state: startingBoard() };
		const result = await queuePremove({ redis: null }, CODE, game, "white", { from: "e2", to: "e4" });
		expect(result).toEqual({ ok: false, code: "your-turn" });
	});

	it("refuses a premove on an inactive game", async () => {
		const game = { status: "finished", current_turn: "white", board_state: startingBoard() };
		const result = await queuePremove({ redis: null }, CODE, game, "black", { from: "e7", to: "e5" });
		expect(result.code).toBe("game-not-active");
	});

	it("honours the #583 premove timing gate once registered", async () => {
		const game = { status: "active", current_turn: "white", board_state: startingBoard() };
		clearMoveTimingState("TIMING1");
		await queuePremove({ redis: null }, "TIMING1", game, "black", { from: "e7", to: "e5" }, 1000);
		recordMoveCompleted("TIMING1", "white", 1100);
		expect(checkMoveTiming("TIMING1", "black", { isPremove: true, now: 1105 }).ok).toBe(true);
		await cancelPremove({ redis: null }, "TIMING1", "black");
		clearMoveTimingState("TIMING1");
	});

	it("executes a legal premove immediately after the opponent's move", async () => {
		const redis = createFakeRedis();
		const board = startingBoard();
		board[6][4] = ".";
		board[4][4] = "P"; // white played e4, black to move
		const gameModel = createGameModel({ status: "active", current_turn: "black", board_state: board, variant: "standard" });

		await queuePremove({ redis }, CODE, { status: "active", current_turn: "white" }, "black", { from: "e7", to: "e5" });
		const result = await tryExecutePremove({ redis, gameModel, chessEngine }, CODE, "black");

		expect(result.executed).toBe(true);
		expect(gameModel.makeMove).toHaveBeenCalledWith(CODE, [1, 4], [3, 4], null);
		expect(result.game.current_turn).toBe("white");
		expect(await getQueuedPremove({ redis }, CODE, "black")).toBeNull();
	});

	it("discards an illegal premove without touching game state", async () => {
		const redis = createFakeRedis();
		const board = startingBoard();
		const gameModel = createGameModel({ status: "active", current_turn: "black", board_state: board });
		const before = JSON.stringify(gameModel.state.game);

		// A knight cannot move like a bishop.
		await queuePremove({ redis }, CODE, { status: "active", current_turn: "white" }, "black", { from: "b8", to: "d6" });
		const result = await tryExecutePremove({ redis, gameModel, chessEngine }, CODE, "black");

		expect(result).toMatchObject({ executed: false, reason: "illegal-premove" });
		expect(gameModel.makeMove).not.toHaveBeenCalled();
		expect(JSON.stringify(gameModel.state.game)).toBe(before);
		expect(await getQueuedPremove({ redis }, CODE, "black")).toBeNull();
	});

	it("discards a premove that would leave the king in check", async () => {
		const redis = createFakeRedis();
		// Black king e8 pinned piece: black bishop e7 pinned by white rook e1.
		const board = Array.from({ length: 8 }, () => Array(8).fill("."));
		board[0][4] = "k";
		board[1][4] = "b";
		board[7][4] = "R";
		board[7][0] = "K";
		const gameModel = createGameModel({ status: "active", current_turn: "black", board_state: board });

		await queuePremove({ redis }, CODE, { status: "active", current_turn: "white" }, "black", { from: "e7", to: "d6" });
		const result = await tryExecutePremove({ redis, gameModel, chessEngine }, CODE, "black");

		expect(result.executed).toBe(false);
		expect(gameModel.makeMove).not.toHaveBeenCalled();
	});

	it("discards a premove whose piece was captured by the opponent's move", async () => {
		const redis = createFakeRedis();
		const board = startingBoard();
		board[1][4] = "."; // the pawn on e7 is gone
		const gameModel = createGameModel({ status: "active", current_turn: "black", board_state: board });

		await queuePremove({ redis }, CODE, { status: "active", current_turn: "white" }, "black", { from: "e7", to: "e5" });
		const result = await tryExecutePremove({ redis, gameModel, chessEngine }, CODE, "black");
		expect(result).toMatchObject({ executed: false, reason: "illegal-premove" });
	});

	it("does not replay a premove when two commits race", async () => {
		const redis = createFakeRedis();
		const board = startingBoard();
		const gameModel = createGameModel({ status: "active", current_turn: "black", board_state: board });
		await queuePremove({ redis }, CODE, { status: "active", current_turn: "white" }, "black", { from: "e7", to: "e5" });

		const queued = await getQueuedPremove({ redis }, CODE, "black");
		const first = await tryExecutePremove({ redis, gameModel, chessEngine }, CODE, "black", queued);
		const second = await tryExecutePremove({ redis, gameModel, chessEngine }, CODE, "black");

		expect(first.executed).toBe(true);
		expect(second).toMatchObject({ executed: false, reason: "no-premove" });
		expect(gameModel.makeMove).toHaveBeenCalledTimes(1);
	});

	it("explicit cancel removes the queued premove", async () => {
		const redis = createFakeRedis();
		await queuePremove({ redis }, CODE, { status: "active", current_turn: "white" }, "black", { from: "e7", to: "e5" });
		expect(await cancelPremove({ redis }, CODE, "black")).toBe(true);
		expect(await getQueuedPremove({ redis }, CODE, "black")).toBeNull();
		expect(await cancelPremove({ redis }, CODE, "black")).toBe(false);
	});

	it("auto-queens a premoved promotion when no piece was given", async () => {
		const redis = createFakeRedis();
		const board = Array.from({ length: 8 }, () => Array(8).fill("."));
		board[0][0] = "k";
		board[7][7] = "K";
		board[6][3] = "p"; // black pawn on d2 about to promote
		const gameModel = createGameModel({ status: "active", current_turn: "black", board_state: board });

		await queuePremove({ redis }, CODE, { status: "active", current_turn: "white" }, "black", { from: "d2", to: "d1" });
		const result = await tryExecutePremove({ redis, gameModel, chessEngine }, CODE, "black");
		expect(result.executed).toBe(true);
		expect(gameModel.makeMove).toHaveBeenCalledWith(CODE, [6, 3], [7, 3], "q");
	});
});

describe("premove socket schemas (Issue #890)", () => {
	const { RegisterPremoveSchema, CancelPremoveSchema } = require("../validators/socketSchemas");

	it("accepts algebraic and tuple squares", () => {
		expect(RegisterPremoveSchema.safeParse({ gameCode: "G", from: "e7", to: "e5" }).success).toBe(true);
		expect(RegisterPremoveSchema.safeParse({ gameCode: "G", from: [1, 4], to: [3, 4], promotion: "q" }).success).toBe(true);
	});

	it("rejects malformed premove payloads", () => {
		expect(RegisterPremoveSchema.safeParse({ gameCode: "G", from: "e9", to: "e5" }).success).toBe(false);
		expect(RegisterPremoveSchema.safeParse({ gameCode: "G", from: [9, 0], to: [3, 4] }).success).toBe(false);
		expect(RegisterPremoveSchema.safeParse({ gameCode: "G", from: "e7", to: "e5", promotion: "k" }).success).toBe(false);
		expect(RegisterPremoveSchema.safeParse({ from: "e7", to: "e5" }).success).toBe(false);
	});

	it("validates cancel_premove", () => {
		expect(CancelPremoveSchema.safeParse({ gameCode: "G" }).success).toBe(true);
		expect(CancelPremoveSchema.safeParse({}).success).toBe(false);
	});
});
