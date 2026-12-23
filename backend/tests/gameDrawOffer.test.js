process.env.SUPABASE_URL = "http://localhost";
process.env.SUPABASE_ANON_KEY = "test-key";

const express = require("express");
const request = require("supertest");

// Stateful in-memory games store backing the mocked Supabase client so
// gameController and gameModel can be exercised end-to-end without a live DB.
const mockGamesStore = new Map();
let mockActiveRedisClient = null;

jest.mock("../config/redis", () => ({
	getRedisClient: jest.fn(() => mockActiveRedisClient),
}));

jest.mock("../config/supabase", () => {
	return {
		from: jest.fn((table) => {
			if (table === "games") {
				return {
					select: jest.fn(() => {
						let targetCode = null;
						const chain = {
							eq: jest.fn((col, val) => {
								if (col === "game_code") targetCode = val;
								return chain;
							}),
							is: jest.fn(() => chain),
							single: jest.fn(async () => {
								const row = mockGamesStore.get(targetCode);
								if (!row) return { data: null, error: null };
								return { data: { ...row }, error: null };
							}),
						};
						return chain;
					}),
					update: jest.fn((patch) => {
						let targetCode = null;
						const chain = {
							eq: jest.fn((col, val) => {
								if (col === "game_code") targetCode = val;
								return chain;
							}),
							select: jest.fn(() => chain),
							single: jest.fn(async () => {
								const existing = mockGamesStore.get(targetCode);
								if (!existing) return { data: null, error: null };
								const updated = { ...existing, ...patch };
								mockGamesStore.set(targetCode, updated);
								return { data: { ...updated }, error: null };
							}),
							then: (resolve, reject) => {
								const existing = mockGamesStore.get(targetCode);
								if (existing) {
									mockGamesStore.set(targetCode, { ...existing, ...patch });
								}
								return Promise.resolve({
									data: existing ? { ...existing, ...patch } : null,
									error: null,
								}).then(resolve, reject);
							},
						};
						return chain;
					}),
				};
			}
			// moves table
			return {
				insert: jest.fn(async () => ({ error: null })),
			};
		}),
	};
});

jest.mock("../services/escrowService", () => ({
	init: jest.fn(),
	getMatch: jest.fn().mockResolvedValue({ status: 1 }),
	resolveWithWinner: jest.fn().mockResolvedValue({ hash: "0xwin" }),
	resolveAsDraw: jest.fn().mockResolvedValue({ hash: "0xdraw" }),
}));

jest.mock("../services/antiCheatService", () => ({
	recordMove: jest.fn().mockResolvedValue(undefined),
	inspectGameSession: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("../services/eventBus", () => ({
	publish: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("../services/leaderboardService", () => ({
	syncPlayerStats: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("../models/userModel", () => ({
	invalidateProfilesForGame: jest.fn().mockResolvedValue(undefined),
	invalidateProfileCache: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("../services/timerService", () => ({
	applyMove: jest.fn(() => ({ whiteMs: 300000, blackMs: 300000, turn: "white" })),
	clearTimer: jest.fn(),
	clearClock: jest.fn(),
	getTimeControls: jest.fn(() => []),
	getClockState: jest.fn(() => null),
}));

const chessEngine = require("../services/chessEngine");
const gameModel = require("../models/gameModel");
const gameController = require("../controllers/gameController");
const timerService = require("../services/timerService");
const userModel = require("../models/userModel");
const gameRoutes = require("../routes/gameRoutes");

function createIoSpy() {
	const rooms = new Map();
	const to = jest.fn((room) => {
		if (!rooms.has(room)) rooms.set(room, []);
		return {
			emit: jest.fn((event, payload) => {
				rooms.get(room).push({ event, payload });
			}),
		};
	});
	return { io: { to }, rooms };
}

function buildApp(io = createIoSpy().io) {
	const app = express();
	app.use(express.json());
	app.set("io", io);
	app.use("/api", gameRoutes);
	return app;
}

function seedGame(gameCode, overrides = {}) {
	const board = chessEngine.initBoard();
	const game = {
		id: `uuid-${gameCode}`,
		game_code: gameCode,
		game_type: "chess",
		variant: "standard",
		board_state: board,
		current_turn: "white",
		status: "active",
		player_white: true,
		player_black: true,
		player_white_address: "GA" + "A".repeat(54),
		player_black_address: "GB" + "B".repeat(54),
		move_count: 6,
		draw_offer: null,
		wager_amount: null,
		captured_white: [],
		captured_black: [],
		halfmove_clock: 0,
		position_history: [chessEngine.getPositionKey(board, "white")],
		last_move: null,
		...overrides,
	};
	mockGamesStore.set(gameCode, game);
	return game;
}

function createFakeRedis() {
	const kv = new Map();
	return {
		_store: kv,
		get: jest.fn(async (key) => (kv.has(key) ? kv.get(key) : null)),
		set: jest.fn(async (key, val) => {
			kv.set(key, val);
			return "OK";
		}),
		del: jest.fn(async (...keys) => {
			let removed = 0;
			for (const k of keys) {
				if (kv.delete(k)) removed += 1;
			}
			return removed;
		}),
	};
}

describe("Draw-by-agreement offer lifecycle (Issue #955)", () => {
	beforeEach(async () => {
		jest.clearAllMocks();
		mockActiveRedisClient = null;
		gameController.clearAllDrawOfferTimers();
		for (const code of mockGamesStore.keys()) {
			await gameModel.clearDrawOfferState(code);
		}
		mockGamesStore.clear();
	});

	afterEach(() => {
		gameController.clearAllDrawOfferTimers();
		jest.useRealTimers();
	});

	describe("Early-game guard (ply < 4)", () => {
		it.each([0, 1, 2, 3])(
			"rejects draw offer when move_count is %i (before move 2 completes)",
			async (moveCount) => {
				const code = `EARLY${moveCount}`;
				seedGame(code, { move_count: moveCount });
				const app = buildApp();

				const res = await request(app)
					.post(`/api/games/${code}/draw/offer`)
					.send({ playerColor: "white" });

				expect(res.status).toBe(400);
				expect(res.body).toEqual({
					success: false,
					error: "Draw offers are allowed after move 2",
				});
				expect(mockGamesStore.get(code).draw_offer).toBeNull();
			},
		);

		it("allows draw offer starting at ply 4 (move_count === 4)", async () => {
			const code = "PLY4OK";
			seedGame(code, { move_count: 4 });
			const { io, rooms } = createIoSpy();
			const app = buildApp(io);

			const res = await request(app)
				.post(`/api/games/${code}/draw/offer`)
				.send({ playerColor: "white" });

			expect(res.status).toBe(200);
			expect(res.body.success).toBe(true);
			expect(res.body.data.draw_offer).toBe("white");
			expect(await gameModel.getLastDrawOfferPly(code, "white")).toBe(4);
			expect(rooms.get(code)).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						event: "game-update",
						payload: expect.objectContaining({ draw_offer: "white" }),
					}),
				]),
			);
		});
	});

	describe("Input and game-state validation", () => {
		it("rejects invalid or missing playerColor with 400", async () => {
			seedGame("VAL01", { move_count: 10 });
			const app = buildApp();

			const missing = await request(app).post("/api/games/VAL01/draw/offer").send({});
			expect(missing.status).toBe(400);
			expect(missing.body.error).toBe("Invalid player color");

			const invalid = await request(app)
				.post("/api/games/VAL01/draw/offer")
				.send({ playerColor: "spectator" });
			expect(invalid.status).toBe(400);
			expect(invalid.body.error).toBe("Invalid player color");
		});

		it("rejects draw offers on missing or non-active games", async () => {
			const app = buildApp();

			const missingRes = await request(app)
				.post("/api/games/NOEXIST/draw/offer")
				.send({ playerColor: "white" });
			expect(missingRes.status).toBe(404);
			expect(missingRes.body.error).toBe("Game not found");

			seedGame("DONE01", { status: "finished", move_count: 20 });
			const finishedRes = await request(app)
				.post("/api/games/DONE01/draw/offer")
				.send({ playerColor: "white" });
			expect(finishedRes.status).toBe(400);
			expect(finishedRes.body.error).toBe("Game is not active");
		});

		it("rejects a conflicting draw offer while opponent offer is still pending", async () => {
			seedGame("CONF01", { move_count: 10 });
			const app = buildApp();

			const first = await request(app)
				.post("/api/games/CONF01/draw/offer")
				.send({ playerColor: "white" });
			expect(first.status).toBe(200);

			const second = await request(app)
				.post("/api/games/CONF01/draw/offer")
				.send({ playerColor: "black" });
			expect(second.status).toBe(409);
			expect(second.body.error).toBe("A draw offer from your opponent is already pending");
		});
	});

	describe("Spam rejection & 6-ply cooldown enforcement", () => {
		it("blocks repeated draw offers from the same player until 6 plies have elapsed", async () => {
			const code = "COOL01";
			seedGame(code, { move_count: 4, current_turn: "black" });
			const app = buildApp();

			// White offers at ply 4
			const initial = await request(app)
				.post(`/api/games/${code}/draw/offer`)
				.send({ playerColor: "white" });
			expect(initial.status).toBe(200);

			// Immediate spam on the same ply (ply 4) -> 429
			const samePlySpam = await request(app)
				.post(`/api/games/${code}/draw/offer`)
				.send({ playerColor: "white" });
			expect(samePlySpam.status).toBe(429);
			expect(samePlySpam.body.error).toBe("Please wait before offering another draw");
			expect(samePlySpam.body.remainingPlies).toBe(6);

			// Clear pending offer (e.g., declined) and advance plies 5..9: all must still be blocked
			await gameModel.clearDrawOffer(code);
			for (let ply = 5; ply <= 9; ply += 1) {
				mockGamesStore.get(code).move_count = ply;
				const retry = await request(app)
					.post(`/api/games/${code}/draw/offer`)
					.send({ playerColor: "white" });
				expect(retry.status).toBe(429);
				expect(retry.body.error).toBe("Please wait before offering another draw");
				expect(retry.body.remainingPlies).toBe(6 - (ply - 4));
			}

			// At ply 10 (6 plies elapsed since ply 4): White can offer again!
			mockGamesStore.get(code).move_count = 10;
			const allowedAgain = await request(app)
				.post(`/api/games/${code}/draw/offer`)
				.send({ playerColor: "white" });
			expect(allowedAgain.status).toBe(200);
			expect(allowedAgain.body.data.draw_offer).toBe("white");
			expect(await gameModel.getLastDrawOfferPly(code, "white")).toBe(10);
		});

		it("tracks cooldown independently per player color", async () => {
			const code = "PERCOL";
			seedGame(code, { move_count: 6, current_turn: "black" });
			const app = buildApp();

			// White offers at ply 6
			const whiteOffer = await request(app)
				.post(`/api/games/${code}/draw/offer`)
				.send({ playerColor: "white" });
			expect(whiteOffer.status).toBe(200);

			// Black implicitly declines by playing e7-e5 (ply 7)
			const moveRes = await request(app)
				.post(`/api/games/${code}/move`)
				.send({ from: [1, 4], to: [3, 4] });
			expect(moveRes.status).toBe(200);

			// White is still on cooldown at ply 7
			const whiteRetry = await request(app)
				.post(`/api/games/${code}/draw/offer`)
				.send({ playerColor: "white" });
			expect(whiteRetry.status).toBe(429);

			// Black has NOT offered yet, so Black can offer at ply 7
			const blackOffer = await request(app)
				.post(`/api/games/${code}/draw/offer`)
				.send({ playerColor: "black" });
			expect(blackOffer.status).toBe(200);
			expect(blackOffer.body.data.draw_offer).toBe("black");
			expect(await gameModel.getLastDrawOfferPly(code, "black")).toBe(7);
		});

		it("persists and reads cooldown and active offer state via Redis when connected", async () => {
			const redis = createFakeRedis();
			mockActiveRedisClient = redis;

			const code = "REDIS1";
			seedGame(code, { move_count: 8 });
			const app = buildApp();

			const first = await request(app)
				.post(`/api/games/${code}/draw/offer`)
				.send({ playerColor: "white" });
			expect(first.status).toBe(200);
			expect(redis.set).toHaveBeenCalledWith(
				`draw_offer:cooldown:${code}:white`,
				"8",
				"EX",
				expect.any(Number),
			);
			expect(redis.set).toHaveBeenCalledWith(
				`draw_offer:active:${code}`,
				expect.stringContaining('"offeredBy":"white"'),
				"EX",
				expect.any(Number),
			);

			// Clear DB draw_offer and advance 2 plies (still within 6-ply cooldown in Redis)
			await gameModel.clearDrawOffer(code);
			mockGamesStore.get(code).move_count = 10;

			const blocked = await request(app)
				.post(`/api/games/${code}/draw/offer`)
				.send({ playerColor: "white" });
			expect(blocked.status).toBe(429);
			expect(blocked.body.remainingPlies).toBe(4);

			// Advance to ply 14 (6 plies elapsed) -> allowed
			mockGamesStore.get(code).move_count = 14;
			const allowed = await request(app)
				.post(`/api/games/${code}/draw/offer`)
				.send({ playerColor: "white" });
			expect(allowed.status).toBe(200);
		});
	});

	describe("Implicit decline on opponent move", () => {
		it("clears pending opponent draw offer and emits game:draw_declined when a move is played", async () => {
			const code = "DECL01";
			seedGame(code, { move_count: 6, current_turn: "black" });
			const { io, rooms } = createIoSpy();
			const app = buildApp(io);

			// White offers a draw
			const offerRes = await request(app)
				.post(`/api/games/${code}/draw/offer`)
				.send({ playerColor: "white" });
			expect(offerRes.status).toBe(200);
			expect(mockGamesStore.get(code).draw_offer).toBe("white");

			// Black plays a normal pawn move (e7 -> e5) instead of accepting
			const moveRes = await request(app)
				.post(`/api/games/${code}/move`)
				.send({ from: [1, 4], to: [3, 4] });

			expect(moveRes.status).toBe(200);
			expect(moveRes.body.data.draw_offer).toBeNull();
			expect(mockGamesStore.get(code).draw_offer).toBeNull();
			expect(await gameModel.getActiveDrawOffer(code)).toBeNull();

			// Verify game:draw_declined event was emitted to the game room
			const declinedEvents = (rooms.get(code) || []).filter(
				(e) => e.event === "game:draw_declined",
			);
			expect(declinedEvents).toHaveLength(1);
			expect(declinedEvents[0].payload).toMatchObject({
				gameCode: code,
				offeredBy: "white",
				declinedBy: "black",
				reason: "implicit_move",
			});

			// Cooldown for White must still be enforced after implicit decline
			const spamRetry = await request(app)
				.post(`/api/games/${code}/draw/offer`)
				.send({ playerColor: "white" });
			expect(spamRetry.status).toBe(429);
		});

		it("preserves a player's own pending draw offer when they move on their turn", async () => {
			const code = "OWNMV1";
			seedGame(code, { move_count: 6, current_turn: "white" });
			const { io, rooms } = createIoSpy();
			const app = buildApp(io);

			// White offers a draw on White's turn, then executes e2 -> e4
			const offerRes = await request(app)
				.post(`/api/games/${code}/draw/offer`)
				.send({ playerColor: "white" });
			expect(offerRes.status).toBe(200);

			const whiteMove = await request(app)
				.post(`/api/games/${code}/move`)
				.send({ from: [6, 4], to: [4, 4] });
			expect(whiteMove.status).toBe(200);
			expect(whiteMove.body.data.draw_offer).toBe("white");

			const declinedAfterWhite = (rooms.get(code) || []).filter(
				(e) => e.event === "game:draw_declined",
			);
			expect(declinedAfterWhite).toHaveLength(0);

			// Now Black plays e7 -> e5: THAT implicitly declines White's offer
			const blackMove = await request(app)
				.post(`/api/games/${code}/move`)
				.send({ from: [1, 4], to: [3, 4] });
			expect(blackMove.status).toBe(200);
			expect(blackMove.body.data.draw_offer).toBeNull();

			const declinedAfterBlack = (rooms.get(code) || []).filter(
				(e) => e.event === "game:draw_declined",
			);
			expect(declinedAfterBlack).toHaveLength(1);
			expect(declinedAfterBlack[0].payload).toMatchObject({
				gameCode: code,
				offeredBy: "white",
				declinedBy: "black",
				reason: "implicit_move",
			});
		});
	});

	describe("30-second automatic draw-offer expiration", () => {
		it("auto-expires an unanswered draw offer after 30 seconds and emits game:draw_declined", async () => {
			jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });

			const code = "EXP001";
			seedGame(code, { move_count: 10 });
			const { io, rooms } = createIoSpy();

			const req = {
				params: { gameCode: code },
				body: { playerColor: "white" },
				app: { get: () => io },
			};
			const res = {
				status: jest.fn().mockReturnThis(),
				json: jest.fn().mockReturnThis(),
			};

			await gameController.offerDraw(req, res);
			expect(res.json).toHaveBeenCalledWith(
				expect.objectContaining({
					success: true,
					data: expect.objectContaining({ draw_offer: "white" }),
				}),
			);
			expect(mockGamesStore.get(code).draw_offer).toBe("white");

			// Advance past 30s expiration window
			await jest.advanceTimersByTimeAsync(gameController.DRAW_OFFER_TTL_MS + 50);

			expect(mockGamesStore.get(code).draw_offer).toBeNull();
			const declinedEvents = (rooms.get(code) || []).filter(
				(e) => e.event === "game:draw_declined",
			);
			expect(declinedEvents).toHaveLength(1);
			expect(declinedEvents[0].payload).toMatchObject({
				gameCode: code,
				offeredBy: "white",
				declinedBy: null,
				reason: "expired",
			});
		});

		it("rejects acceptDraw if the offer has already expired past 30 seconds", async () => {
			const code = "EXP002";
			seedGame(code, { move_count: 10 });
			const app = buildApp();

			const now = Date.now();
			await gameModel.offerDraw(code, "white", {
				currentPly: 10,
				now: now - gameModel.DRAW_OFFER_TTL_MS - 1000,
			});

			const acceptRes = await request(app)
				.post(`/api/games/${code}/draw/accept`)
				.send({ playerColor: "black" });

			expect(acceptRes.status).toBe(400);
			expect(acceptRes.body).toEqual({
				success: false,
				error: "Draw offer has expired",
			});
			expect(mockGamesStore.get(code).draw_offer).toBeNull();
			expect(mockGamesStore.get(code).status).toBe("active");
		});
	});

	describe("Mutual draw acceptance", () => {
		it("concludes the game as a draw when the opponent accepts a valid pending offer", async () => {
			const code = "ACPT01";
			seedGame(code, { move_count: 12, current_turn: "black" });
			const { io, rooms } = createIoSpy();
			const app = buildApp(io);

			const offerRes = await request(app)
				.post(`/api/games/${code}/draw/offer`)
				.send({ playerColor: "white" });
			expect(offerRes.status).toBe(200);

			const acceptRes = await request(app)
				.post(`/api/games/${code}/draw/accept`)
				.send({ playerColor: "black" });

			expect(acceptRes.status).toBe(200);
			expect(acceptRes.body.success).toBe(true);
			expect(acceptRes.body.data).toMatchObject({
				status: "finished",
				winner: "draw",
				draw_offer: null,
				end_reason: "draw_agreed",
			});
			expect(timerService.clearTimer).toHaveBeenCalledWith(code);
			expect(timerService.clearClock).toHaveBeenCalledWith(code);
			expect(userModel.invalidateProfilesForGame).toHaveBeenCalledWith(
				expect.objectContaining({ game_code: code, status: "finished" }),
			);
			expect(await gameModel.getActiveDrawOffer(code)).toBeNull();
			expect(await gameModel.getLastDrawOfferPly(code, "white")).toBeNull();
			expect(rooms.get(code)).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						event: "game-update",
						payload: expect.objectContaining({ status: "finished", winner: "draw" }),
					}),
				]),
			);
		});

		it("supports legacy acceptDraw calls without a request body", async () => {
			const code = "ACPT02";
			seedGame(code, { move_count: 14 });
			const app = buildApp();

			await request(app)
				.post(`/api/games/${code}/draw/offer`)
				.send({ playerColor: "white" });

			const acceptRes = await request(app)
				.post(`/api/games/${code}/draw/accept`)
				.send({});

			expect(acceptRes.status).toBe(200);
			expect(acceptRes.body.data).toMatchObject({
				status: "finished",
				winner: "draw",
				end_reason: "draw_agreed",
			});
		});

		it("rejects accepting your own draw offer", async () => {
			const code = "SELF01";
			seedGame(code, { move_count: 10 });
			const app = buildApp();

			await request(app)
				.post(`/api/games/${code}/draw/offer`)
				.send({ playerColor: "white" });

			const selfAccept = await request(app)
				.post(`/api/games/${code}/draw/accept`)
				.send({ playerColor: "white" });

			expect(selfAccept.status).toBe(400);
			expect(selfAccept.body.error).toBe("Cannot accept your own draw offer");
			expect(mockGamesStore.get(code).status).toBe("active");
		});

		it("rejects accepting a draw when no draw offer is pending", async () => {
			const code = "NOOFR1";
			seedGame(code, { move_count: 10 });
			const app = buildApp();

			const res = await request(app)
				.post(`/api/games/${code}/draw/accept`)
				.send({ playerColor: "black" });

			expect(res.status).toBe(400);
			expect(res.body.error).toBe("No draw offer pending");
		});
	});
});
