const express = require("express");
const request = require("supertest");
const {
	EndgameService,
	countPiecesInFen,
	normalizeTablebaseFen,
	buildCacheKey,
} = require("../services/endgameService");
const endgameRoutes = require("../routes/endgameRoutes");

describe("Syzygy Endgame Tablebase Service (#837)", () => {
	const kpkFen = "8/8/8/8/4k3/8/4P3/4K3 w - - 0 1";
	const kpkFenDifferentCounters = "8/8/8/8/4k3/8/4P3/4K3 w - - 14 42";
	const startFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

	test("counts pieces and normalizes FEN move counters to share cache keys", () => {
		expect(countPiecesInFen(startFen)).toBe(32);
		expect(countPiecesInFen(kpkFen)).toBe(3);

		const norm1 = normalizeTablebaseFen(kpkFen);
		const norm2 = normalizeTablebaseFen(kpkFenDifferentCounters);
		expect(norm1).toBe(norm2);
		expect(buildCacheKey(norm1)).toBe(buildCacheKey(norm2));
	});

	test("short-circuits locally when piece count exceeds 7 without HTTP or Redis calls", async () => {
		const http = { get: jest.fn() };
		const redis = { get: jest.fn(), set: jest.fn() };
		const service = new EndgameService({ http, redis });

		const result = await service.probe(startFen);
		expect(result).toEqual({
			eligible: false,
			reason: "piece_count_exceeds_7",
			pieceCount: 32,
		});
		expect(http.get).not.toHaveBeenCalled();
		expect(redis.get).not.toHaveBeenCalled();
	});

	test("returns cached result on Redis hit without calling upstream", async () => {
		const cachedPayload = {
			category: "win",
			dtz: 15,
			dtm: null,
			checkmate: false,
			stalemate: false,
			moves: [{ uci: "e1f2", san: "Kf2", category: "win", dtz: 15 }],
		};
		const http = { get: jest.fn() };
		const redis = {
			get: jest.fn().mockResolvedValue(JSON.stringify(cachedPayload)),
			set: jest.fn(),
		};
		const service = new EndgameService({ http, redis });

		const result = await service.probe(kpkFenDifferentCounters);
		expect(result).toEqual({
			eligible: true,
			cached: true,
			...cachedPayload,
		});
		expect(http.get).not.toHaveBeenCalled();
	});

	test("trips circuit breaker after 5 upstream failures and recovers after cooldown", async () => {
		const http = { get: jest.fn().mockRejectedValue(new Error("ECONNREFUSED")) };
		const service = new EndgameService({
			http,
			redis: { get: jest.fn().mockResolvedValue(null), set: jest.fn() },
			failureThreshold: 5,
			cooldownMs: 1000,
		});

		for (let i = 0; i < 5; i++) {
			await expect(service.probe(kpkFen)).rejects.toMatchObject({ statusCode: 503, degraded: true });
		}
		expect(http.get).toHaveBeenCalledTimes(5);

		// Circuit is now open: 6th call fails immediately without hitting upstream
		await expect(service.probe(kpkFen)).rejects.toMatchObject({ statusCode: 503, degraded: true });
		expect(http.get).toHaveBeenCalledTimes(5);

		// Simulate cooldown elapsed -> half-open probe succeeds and resets circuit
		service.circuitOpenedAt = Date.now() - 2000;
		http.get.mockResolvedValueOnce({
			data: { category: "win", dtz: 1, checkmate: false, stalemate: false, moves: [] },
		});
		const recovered = await service.probe(kpkFen);
		expect(recovered.eligible).toBe(true);
		expect(recovered.category).toBe("win");
		expect(service.consecutiveFailures).toBe(0);
	});

	test("GET /api/endgame/probe rejects invalid or missing FEN with HTTP 400", async () => {
		const app = express();
		app.use("/api/endgame", endgameRoutes);

		const missing = await request(app).get("/api/endgame/probe");
		expect(missing.status).toBe(400);

		const malformed = await request(app).get("/api/endgame/probe?fen=not-a-valid-fen");
		expect(malformed.status).toBe(400);
	});
});
