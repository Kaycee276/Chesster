const express = require("express");
const request = require("supertest");
const {
	AchievementService,
	ACHIEVEMENT_CATALOG,
} = require("../services/achievementService");
const eventBusModule = require("../services/eventBus");
const achievementRoutes = require("../routes/achievementRoutes");

function createInMemoryAchievementDb() {
	const rows = new Map(); // `${wallet}:${key}` -> row

	return {
		rows,
		from() {
			const filters = {};
			let upsertRow = null;
			let ignoreDup = false;

			const execute = async () => {
				if (upsertRow) {
					const compositeKey = `${upsertRow.wallet_address}:${upsertRow.achievement_key}`;
					if (ignoreDup && rows.has(compositeKey)) {
						return { data: null, error: null };
					}
					rows.set(compositeKey, upsertRow);
					return { data: upsertRow, error: null };
				}
				const list = Array.from(rows.values()).filter(
					(r) => !filters.wallet_address || r.wallet_address === filters.wallet_address,
				);
				return { data: list, error: null };
			};

			const query = {
				upsert: (row, opts = {}) => {
					upsertRow = row;
					ignoreDup = Boolean(opts.ignoreDuplicates);
					return query;
				},
				select: () => query,
				eq: (col, val) => {
					filters[col] = val;
					return query;
				},
				order: () => query,
				maybeSingle: async () => execute(),
				then: (resolve, reject) => execute().then(resolve, reject),
			};
			return query;
		},
	};
}

describe("Achievement Engine & Routes (#838)", () => {
	test("defines at least 12 achievements across combat, tactics, wager, tournament, social", () => {
		expect(ACHIEVEMENT_CATALOG.length).toBeGreaterThanOrEqual(12);
		const categories = new Set(ACHIEVEMENT_CATALOG.map((a) => a.category));
		expect(categories).toEqual(new Set(["combat", "tactics", "wager", "tournament", "social"]));
	});

	test("evaluates predicates accurately and enforces idempotent double-trigger protection", async () => {
		const db = createInMemoryAchievementDb();
		const emit = jest.fn();
		const io = { to: jest.fn(() => ({ emit })) };
		const service = new AchievementService({ db, io });

		const payload = {
			walletAddress: "GALICE",
			isWinner: true,
			totalWins: 1,
			finalMove: { is_checkmate: true, piece: "N" },
			playerRating: 1400,
			opponentRating: 1650,
			timeControl: "bullet",
			remainingSeconds: 45,
			wagerAmount: 150,
			gamesPlayed: 100,
			winStreak: 5,
			moveCount: 65,
			referralCount: 3,
		};

		const first = await service.evaluateAndUnlock("game:completed", payload);
		const keys = first.map((a) => a.achievement_key);
		expect(keys).toEqual(
			expect.arrayContaining([
				"FIRST_BLOOD",
				"SMOTHERED_MATE",
				"GIANT_SLAYER",
				"SPEED_DEMON",
				"CENTURION",
				"UNDEFEATED_STREAK",
				"ENDGAME_SURGEON",
				"HIGH_ROLLER",
				"SOCIAL_AMBASSADOR",
			]),
		);
		expect(emit).toHaveBeenCalledTimes(first.length);

		// Duplicate event delivery must not duplicate rows or emit again
		const second = await service.evaluateAndUnlock("game:completed", payload);
		expect(second).toHaveLength(0);
		expect(emit).toHaveBeenCalledTimes(first.length);

		const profile = await service.getPlayerAchievements("GALICE");
		expect(profile.unlocked).toHaveLength(first.length);
		expect(profile.completionPercentage).toBeGreaterThan(0);
	});

	test("evaluates puzzle and tournament predicates", async () => {
		const db = createInMemoryAchievementDb();
		const service = new AchievementService({ db });

		const puzzleUnlocks = await service.evaluateAndUnlock("puzzle:solved", {
			walletAddress: "GBOB",
			puzzleSolveStreak: 7,
			puzzlesSolved: 50,
		});
		expect(puzzleUnlocks.map((u) => u.achievement_key)).toEqual([
			"TACTICIAN_STREAK",
			"PUZZLE_MASTER",
		]);

		const tourneyUnlocks = await service.evaluateAndUnlock("tournament:completed", {
			walletAddress: "GBOB",
			placement: 1,
		});
		expect(tourneyUnlocks.map((u) => u.achievement_key)).toEqual(["TOURNAMENT_VICTOR"]);
	});

	test("isolates evaluator errors on eventBus without failing publisher", async () => {
		const EventBusClass = eventBusModule.constructor;
		const bus = new EventBusClass({
			redisUrl: null,
			logger: { warn: jest.fn(), error: jest.fn() },
		});
		const failingDb = {
			from: () => {
				throw new Error("DB connection lost");
			},
		};
		const service = new AchievementService({ db: failingDb });
		service.registerEventHandlers(bus);

		await expect(
			bus.publish("game:completed", { walletAddress: "GALICE", isWinner: true, totalWins: 1 }),
		).resolves.toBeDefined();

		await bus.close();
	});

	test("exposes GET /api/achievements catalog route", async () => {
		const app = express();
		app.use("/api", achievementRoutes);

		const res = await request(app).get("/api/achievements");
		expect(res.status).toBe(200);
		expect(res.body.success).toBe(true);
		expect(res.body.data.length).toBeGreaterThanOrEqual(12);
	});
});
