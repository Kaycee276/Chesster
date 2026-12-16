const path = require("path");
const express = require("express");
const request = require("supertest");

jest.mock("../services/botService", () => ({
	getBestMove: jest.fn(),
	analyzePosition: jest.fn(),
	isValidBotLevel: jest.requireActual("../services/botService").isValidBotLevel,
}));
jest.mock("../models/gameModel", () => ({ getGame: jest.fn(), makeMove: jest.fn() }));

const botService = require("../services/botService");
const { BotService } = jest.requireActual("../services/botService");
const { StockfishPool } = require("../services/stockfishPool");
const gameModel = require("../models/gameModel");
const botRoutes = require("../routes/botRoutes");

const FAKE_ENGINE = path.join(__dirname, "fixtures", "fakeUciEngine.js");

function buildApp() {
	const app = express();
	app.use(express.json());
	app.set("io", { to: jest.fn(() => ({ emit: jest.fn() })) });
	app.use("/api", botRoutes);
	return app;
}

function codedError(message, code) {
	return Object.assign(new Error(message), { code });
}

describe("bot routes worker-pool error handling", () => {
	const board = [["."]];

	beforeEach(() => jest.clearAllMocks());

	it("returns the move computed by the bot service", async () => {
		const move = { from: [6, 4], to: [4, 4], promotion: null, uci: "e2e4", engine: "stockfish" };
		botService.getBestMove.mockResolvedValue(move);

		const res = await request(buildApp()).post("/api/bot/move").send({ board, turn: "white", difficulty: "master" });

		expect(res.status).toBe(200);
		expect(res.body.data).toEqual(move);
		expect(botService.getBestMove).toHaveBeenCalledWith(board, "white", null, "master", 0);
	});

	it("maps a bot move timeout to 504", async () => {
		botService.getBestMove.mockRejectedValue(codedError("Bot move exceeded 3000ms", "BOT_TIMEOUT"));

		const res = await request(buildApp()).post("/api/bot/move").send({ board, turn: "white" });

		expect(res.status).toBe(504);
		expect(res.body).toEqual({ success: false, error: "Bot move exceeded 3000ms" });
	});

	it("maps a saturated worker queue to 503", async () => {
		botService.getBestMove.mockRejectedValue(codedError("Bot engine is busy", "BOT_QUEUE_FULL"));

		const res = await request(buildApp()).post("/api/bot/move").send({ board, turn: "white" });

		expect(res.status).toBe(503);
	});

	it("maps pool errors on the stateful bot-move route and does not apply a move", async () => {
		gameModel.getGame.mockResolvedValue({ status: "active", board_state: board, current_turn: "black", move_count: 3 });
		botService.getBestMove.mockRejectedValue(codedError("Bot move exceeded 3000ms", "BOT_TIMEOUT"));

		const res = await request(buildApp()).post("/api/games/ABC123/bot-move").send({ difficulty: "beginner" });

		expect(res.status).toBe(504);
		expect(gameModel.makeMove).not.toHaveBeenCalled();
	});

	it("keeps 400 for ordinary errors on the stateful route", async () => {
		gameModel.getGame.mockResolvedValue({ status: "active", board_state: board, current_turn: "black", move_count: 3 });
		botService.getBestMove.mockResolvedValue({ from: [1, 4], to: [3, 4], promotion: null });
		gameModel.makeMove.mockRejectedValue(new Error("Invalid move"));

		const res = await request(buildApp()).post("/api/games/ABC123/bot-move").send({});

		expect(res.status).toBe(400);
	});
});

describe("bot routes level (1-8) selection", () => {
	const board = [["."]];

	beforeEach(() => jest.clearAllMocks());

	it("passes a valid level to the bot service, taking precedence over difficulty", async () => {
		botService.getBestMove.mockResolvedValue({ from: [6, 4], to: [4, 4], promotion: null });

		const res = await request(buildApp()).post("/api/bot/move").send({ board, turn: "white", level: 3, difficulty: "master" });

		expect(res.status).toBe(200);
		expect(botService.getBestMove).toHaveBeenCalledWith(board, "white", null, { level: 3 }, 0);
	});

	it.each([0, 9, 2.5, "4", null])("rejects level %p with 400 without querying the engine", async (level) => {
		const res = await request(buildApp()).post("/api/bot/move").send({ board, turn: "white", level });

		expect(res.status).toBe(400);
		expect(res.body.error).toMatch(/level must be an integer from 1 to 8/);
		expect(botService.getBestMove).not.toHaveBeenCalled();
	});

	it("validates level on the stateful route before loading the game", async () => {
		const res = await request(buildApp()).post("/api/games/ABC123/bot-move").send({ level: 12 });

		expect(res.status).toBe(400);
		expect(gameModel.getGame).not.toHaveBeenCalled();
	});
});

describe("POST /api/bot/analyze-position (Issue #888 MultiPV)", () => {
	const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
	let realBot;

	beforeEach(() => {
		jest.clearAllMocks();
		if (botRoutes.analyzePositionLimiter && typeof botRoutes.analyzePositionLimiter.reset === "function") {
			botRoutes.analyzePositionLimiter.reset();
		}
	});

	afterEach(async () => {
		if (realBot) {
			await realBot.shutdown();
			realBot = null;
		}
	});

	it("returns sorted top-3 MultiPV candidate lines using fakeUciEngine through StockfishPool", async () => {
		realBot = new BotService(new StockfishPool({
			size: 1,
			workerData: { enginePath: process.execPath, engineArgs: [FAKE_ENGINE, "multipv"] },
		}));
		botService.analyzePosition.mockImplementation((fen, opts) => realBot.analyzePosition(fen, opts));

		const res = await request(buildApp())
			.post("/api/bot/analyze-position")
			.send({ fen: START_FEN });

		expect(res.status).toBe(200);
		expect(res.body.success).toBe(true);
		expect(res.body.data).toEqual({
			fen: START_FEN,
			depth: 12,
			multiPv: 3,
			bestMove: "e2e4",
			lines: [
				{ rank: 1, depth: 12, cp: 34, mate: null, pv: ["e2e4", "e7e5", "g1f3"] },
				{ rank: 2, depth: 12, cp: 21, mate: null, pv: ["d2d4", "d7d5", "c2c4"] },
				{ rank: 3, depth: 12, cp: 12, mate: null, pv: ["c2c4", "e7e5", "b1c3"] },
			],
		});
		expect(res.headers["x-ratelimit-limit"]).toBeDefined();
	});

	it("supports custom bounded depth and multiPv (including mate scores) via fakeUciEngine", async () => {
		realBot = new BotService(new StockfishPool({
			size: 1,
			workerData: { enginePath: process.execPath, engineArgs: [FAKE_ENGINE, "multipv"] },
		}));
		botService.analyzePosition.mockImplementation((fen, opts) => realBot.analyzePosition(fen, opts));

		const res = await request(buildApp())
			.post("/api/bot/analyze-position")
			.send({ fen: START_FEN, depth: 16, multiPv: 4 });

		expect(res.status).toBe(200);
		expect(res.body.data.depth).toBe(16);
		expect(res.body.data.multiPv).toBe(4);
		expect(res.body.data.lines).toHaveLength(4);
		expect(res.body.data.lines[3]).toEqual({
			rank: 4,
			depth: 16,
			cp: null,
			mate: 4,
			pv: ["g1f3", "d7d5", "d2d4"],
		});
	});

	it.each([
		[{}, "missing fen"],
		[{ fen: "not-a-valid-fen" }, "invalid fen"],
		[{ fen: START_FEN, depth: 0 }, "depth below 1"],
		[{ fen: START_FEN, depth: 19 }, "depth above 18"],
		[{ fen: START_FEN, depth: 12.5 }, "non-integer depth"],
		[{ fen: START_FEN, multiPv: 0 }, "multiPv below 1"],
		[{ fen: START_FEN, multiPv: 6 }, "multiPv above 5"],
		[{ fen: START_FEN, multiPv: "3" }, "string multiPv"],
	])("rejects invalid payload (%j — %s) with 400 before touching the pool", async (payload) => {
		const res = await request(buildApp())
			.post("/api/bot/analyze-position")
			.send(payload);

		expect(res.status).toBe(400);
		expect(res.body.success).toBe(false);
		expect(botService.analyzePosition).not.toHaveBeenCalled();
	});

	it("maps ENGINE_UNAVAILABLE and BOT_TIMEOUT to 503 and 504", async () => {
		botService.analyzePosition.mockRejectedValueOnce(codedError("Stockfish unavailable", "ENGINE_UNAVAILABLE"));
		const res503 = await request(buildApp())
			.post("/api/bot/analyze-position")
			.send({ fen: START_FEN });
		expect(res503.status).toBe(503);

		botService.analyzePosition.mockRejectedValueOnce(codedError("Analysis timed out", "BOT_TIMEOUT"));
		const res504 = await request(buildApp())
			.post("/api/bot/analyze-position")
			.send({ fen: START_FEN });
		expect(res504.status).toBe(504);
	});
});
