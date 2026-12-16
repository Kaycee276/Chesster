jest.mock("../config/supabase", () => ({}));
jest.mock("../models/gameModel", () => ({ recordCheatAnalysis: jest.fn() }));
jest.mock("../services/botService", () => ({
	analyzeFen: jest.fn(),
	boardToFEN: jest.fn(() => "test-fen"),
}));

const {
	AntiCheatService,
	analyzeMoveTimeDistribution,
	calculateVariance,
	calculatePearsonCorrelation,
	computeTabSwitchCorrelation,
	sanitizeFocusLossEvents,
	TAB_SWITCH_CORRELATION_FLAG,
} = require("../services/antiCheatService");
const {
	FocusLossEventSchema,
	FocusTelemetrySchema,
	MAX_FOCUS_LOSS_EVENTS,
} = require("../validators/socketSchemas");
const {
	recordMoveSubmissionTimestamp,
	getMoveSubmissionTimestamps,
	clearMoveSubmissionTimestamps,
} = require("../socket/moveAuthority");

describe("Issue #553: Compute move time entropy variance to flag programmatic bot play", () => {
	beforeEach(() => {
		clearMoveSubmissionTimestamps("game_test");
	});

	describe("calculateVariance", () => {
		it("calculates accurate population variance σ²", () => {
			// Values: [2, 4, 4, 4, 5, 5, 7, 9]. Mean = 5.
			// Squared diffs: [9, 1, 1, 1, 0, 0, 4, 16] = 32 / 8 = 4.
			const values = [2, 4, 4, 4, 5, 5, 7, 9];
			expect(calculateVariance(values)).toBe(4);
		});

		it("returns 0 for empty array or identical values", () => {
			expect(calculateVariance([])).toBe(0);
			expect(calculateVariance([1.2, 1.2, 1.2, 1.2])).toBe(0);
		});
	});

	describe("calculatePearsonCorrelation", () => {
		it("calculates accurate Pearson correlation R", () => {
			const x = [1, 2, 3, 4, 5];
			const y = [2, 4, 6, 8, 10]; // Perfect positive correlation
			expect(calculatePearsonCorrelation(x, y)).toBe(1);

			const yNeg = [10, 8, 6, 4, 2]; // Perfect negative correlation
			expect(calculatePearsonCorrelation(x, yNeg)).toBe(-1);
		});

		it("returns 0 when there is no variation or independent arrays", () => {
			const x = [1.2, 1.2, 1.2, 1.2];
			const y = [10, 20, 30, 40];
			expect(calculatePearsonCorrelation(x, y)).toBe(0);
		});
	});

	describe("analyzeMoveTimeDistribution", () => {
		it("flags synthetic bot move sequences with constant delay (low variance, isSuspectTiming: true)", () => {
			// Synthetic bot with fixed delay: 1.2s ± 0.02s across 20 moves
			const botMoveTimes = [
				1.21, 1.19, 1.20, 1.22, 1.18, 1.21, 1.20, 1.19, 1.22, 1.20,
				1.21, 1.19, 1.20, 1.22, 1.18, 1.21, 1.20, 1.19, 1.22, 1.20,
			];
			const evaluations = [
				15, 20, 110, 350, 40, 25, 90, 200, 30, 45,
				80, 150, 30, 60, 400, 12, 18, 220, 45, 10,
			];

			const result = analyzeMoveTimeDistribution(botMoveTimes, evaluations);

			expect(result.isSuspectTiming).toBe(true);
			expect(result.timingVariance).toBeLessThan(0.01);
			expect(result.flagReason).toMatch(/Low move time variance/);
			// Bot delays do not correlate with position complexity
			expect(Math.abs(result.complexityCorrelation)).toBeLessThan(0.3);
		});

		it("flags synthetic uniform bot millisecond timestamps", () => {
			// Durations in milliseconds: 1200ms ± 15ms across 16 moves
			const botMoveTimesMs = Array.from({ length: 16 }, () => 1200 + (Math.random() * 20 - 10));
			const result = analyzeMoveTimeDistribution(botMoveTimesMs);

			expect(result.isSuspectTiming).toBe(true);
			expect(result.timingVariance).toBeLessThan(0.01);
		});

		it("keeps natural human deliberation low risk without false positives", () => {
			// Natural human timing: recaptures / book are fast (0.5s - 1.5s), tactics are long (12s - 25s)
			const humanMoveTimes = [
				0.8, 1.2, 0.9, 1.5, 1.1,
				8.5, 14.2, 0.6, 22.4, 3.2,
				11.8, 0.7, 18.0, 1.4, 9.6,
				16.2, 0.5, 12.1, 4.5, 7.8,
			];
			// Evals correlate with thinking time: high eval swings have longer deliberation
			const evaluations = [
				10, 12, 15, 14, 20,
				85, 140, 10, 260, 35,
				120, 15, 190, 20, 95,
				170, 10, 130, 40, 80,
			];

			const result = analyzeMoveTimeDistribution(humanMoveTimes, evaluations);

			expect(result.isSuspectTiming).toBe(false);
			expect(result.timingVariance).toBeGreaterThan(10);
			expect(result.flagReason).toBeNull();
			// Deliberation positively correlates with position complexity
			expect(result.complexityCorrelation).toBeGreaterThan(0.7);
		});

		it("does not flag sequences with fewer than minMoves (< 15)", () => {
			const shortBotSequence = [1.2, 1.2, 1.2, 1.2, 1.2, 1.2, 1.2, 1.2]; // 8 moves
			const result = analyzeMoveTimeDistribution(shortBotSequence);

			expect(result.isSuspectTiming).toBe(false);
			expect(result.timingVariance).toBe(0);
		});
	});

	describe("moveAuthority move timestamp tracking", () => {
		it("records and retrieves precise millisecond timestamps per move submission", () => {
			const t1 = 1700000000000;
			const t2 = 1700000002500;

			recordMoveSubmissionTimestamp("game_test", "white", t1);
			recordMoveSubmissionTimestamp("game_test", "white", t2);
			recordMoveSubmissionTimestamp("game_test", "black", t1 + 1000);

			const whiteTimestamps = getMoveSubmissionTimestamps("game_test", "white");
			const blackTimestamps = getMoveSubmissionTimestamps("game_test", "black");

			expect(whiteTimestamps).toEqual([t1, t2]);
			expect(blackTimestamps).toEqual([t1 + 1000]);

			clearMoveSubmissionTimestamps("game_test");
			expect(getMoveSubmissionTimestamps("game_test", "white")).toEqual([]);
		});
	});
});

describe("Issue #887: Tab-switch focus-loss correlation with uniform move-time Z-scores", () => {
	function buildTimedMoves(count, { baseTs = 1_700_000_000_000, intervalMs = 6000, durationMs = 2800 } = {}) {
		return Array.from({ length: count }, (_, idx) => ({
			ply: idx + 1,
			timestamp: baseTs + (idx + 1) * intervalMs,
			durationMs: typeof durationMs === "function" ? durationMs(idx) : durationMs,
			legalMoveCount: 25,
		}));
	}

	describe("FocusTelemetrySchema & sanitizeFocusLossEvents", () => {
		it("accepts valid bounded focusLossEvents telemetry", () => {
			const parsed = FocusTelemetrySchema.safeParse({
				gameCode: "GAME42",
				playerColor: "white",
				focusLossEvents: [
					{ ply: 8, hiddenMs: 2400, timestamp: 1_700_000_010_000 },
					{ ply: 10, hiddenMs: 3100, timestamp: 1_700_000_022_000 },
				],
			});
			expect(parsed.success).toBe(true);
			expect(parsed.data.focusLossEvents).toHaveLength(2);
		});

		it("rejects oversized arrays and out-of-bounds focusLossEvents", () => {
			const tooMany = Array.from({ length: MAX_FOCUS_LOSS_EVENTS + 1 }, (_, i) => ({
				ply: (i % 100) + 1,
				hiddenMs: 2000,
				timestamp: 1_700_000_000_000 + i * 1000,
			}));
			expect(FocusTelemetrySchema.safeParse({ gameCode: "G1", focusLossEvents: tooMany }).success).toBe(false);
			expect(FocusLossEventSchema.safeParse({ ply: 0, hiddenMs: 2000, timestamp: 1000 }).success).toBe(false);
			expect(FocusLossEventSchema.safeParse({ ply: 10, hiddenMs: -50, timestamp: 1000 }).success).toBe(false);
			expect(FocusLossEventSchema.safeParse({ ply: 10, hiddenMs: 500_000, timestamp: 1000 }).success).toBe(false);
		});

		it("sanitizeFocusLossEvents caps length and filters malformed entries", () => {
			const raw = [
				{ ply: 6, hiddenMs: 2100, timestamp: 10000 },
				{ ply: -1, hiddenMs: 2100, timestamp: 10000 },
				{ ply: 7, hiddenMs: 999_999, timestamp: 12000 },
				null,
				{ ply: 8, hiddenMs: 1800, timestamp: 15000 },
			];
			const sanitized = sanitizeFocusLossEvents(raw);
			expect(sanitized).toEqual([
				{ ply: 6, hiddenMs: 2100, timestamp: 10000 },
				{ ply: 8, hiddenMs: 1800, timestamp: 15000 },
			]);
		});
	});

	describe("computeTabSwitchCorrelation", () => {
		it("returns zero score for short games (< 10 moves) or empty focus events", () => {
			const shortMoves = buildTimedMoves(8);
			const events = [{ ply: 6, hiddenMs: 2500, timestamp: shortMoves[5].timestamp - 1500 }];
			expect(computeTabSwitchCorrelation(shortMoves, events)).toMatchObject({
				score: 0,
				matchedPlies: [],
				flagged: false,
			});
			expect(computeTabSwitchCorrelation(buildTimedMoves(15), [])).toMatchObject({
				score: 0,
				matchedPlies: [],
				flagged: false,
			});
		});

		it("does not flag a benign single accidental alt-tab", () => {
			const moves = buildTimedMoves(16, {
				durationMs: (i) => [1200, 900, 1500, 800, 2100, 9500, 1400, 18000, 2600, 6200, 1100, 14200, 3100, 8000, 950, 11000][i],
			});
			const singleBlur = [
				{ ply: 9, hiddenMs: 2200, timestamp: moves[8].timestamp - 1200 },
			];
			const result = computeTabSwitchCorrelation(moves, singleBlur);

			expect(result.matchedPlies).toEqual([9]);
			expect(result.score).toBe(0);
			expect(result.flagged).toBe(false);
			expect(result.flagType).toBeNull();
		});

		it("ignores brief focus flickers (< 1500ms) and stale blurs (> 5s before move)", () => {
			const moves = buildTimedMoves(15, { intervalMs: 12000, durationMs: 2800 });
			const nonQualifying = [
				{ ply: 7, hiddenMs: 800, timestamp: moves[6].timestamp - 1000 },
				{ ply: 8, hiddenMs: 1499, timestamp: moves[7].timestamp - 1000 },
				{ ply: 9, hiddenMs: 2500, timestamp: moves[8].timestamp - 9500 },
				{ ply: 10, hiddenMs: 2500, timestamp: moves[9].timestamp + 500 },
			];
			const result = computeTabSwitchCorrelation(moves, nonQualifying);

			expect(result.matchedPlies).toEqual([]);
			expect(result.score).toBe(0);
			expect(result.flagged).toBe(false);
		});

		it("flags systematic engine-tabbing bursts paired with robotic 2-4s move durations", () => {
			const moves = buildTimedMoves(18, {
				intervalMs: 8000,
				durationMs: (i) => 2750 + (i % 3) * 40,
			});
			const systematicBlurs = [6, 7, 8, 9, 10, 11, 12, 13].map((ply) => ({
				ply,
				hiddenMs: 2300,
				timestamp: moves[ply - 1].timestamp - 2800,
			}));

			const result = computeTabSwitchCorrelation(moves, systematicBlurs);

			expect(result.matchedPlies).toEqual([6, 7, 8, 9, 10, 11, 12, 13]);
			expect(result.timingHomogeneityBoost).toBe(true);
			expect(result.score).toBeGreaterThanOrEqual(0.8);
			expect(result.flagged).toBe(true);
			expect(result.flagType).toBe(TAB_SWITCH_CORRELATION_FLAG);
		});

		it("supports plain moveDurations arrays matched by non-book ply", () => {
			const durations = Array.from({ length: 16 }, () => 2900);
			const focusEvents = [6, 8, 9, 11, 12, 14].map((ply) => ({
				ply,
				hiddenMs: 2100,
				timestamp: 1_700_000_000_000 + ply * 5000,
			}));
			const result = computeTabSwitchCorrelation(durations, focusEvents);

			expect(result.matchedPlies).toEqual([6, 8, 9, 11, 12, 14]);
			expect(result.flagged).toBe(true);
			expect(result.flagType).toBe(TAB_SWITCH_CORRELATION_FLAG);
		});
	});

	describe("AntiCheatService.analyzeGame integration", () => {
		it("surfaces TAB_SWITCH_CORRELATION flag and elevates suspicion score without flagging benign opponent", async () => {
			const baseTs = 1_700_000_000_000;
			const telemetry = [];
			for (let i = 0; i < 16; i++) {
				const moveNumber = i + 1;
				telemetry.push({
					id: `w-${moveNumber}`,
					player_address: "GWHITE_CHEATER",
					move_timestamp_ms: baseTs + i * 12000 + 3000,
					move_duration_ms: 2800 + (i % 2) * 30,
					event_data: {
						color: "white",
						moveNumber,
						legalMoveCount: 24,
						move: { from: [6, 4], to: [4, 4] },
						boardBefore: [],
						boardAfter: [],
					},
				});
				telemetry.push({
					id: `b-${moveNumber}`,
					player_address: "GBLACK_HUMAN",
					move_timestamp_ms: baseTs + i * 12000 + 8000,
					move_duration_ms: [1100, 900, 2400, 6500, 1200, 14000, 3200, 8800, 900, 15200, 2100, 7400, 1600, 11800, 4100, 9200][i],
					event_data: {
						color: "black",
						moveNumber,
						legalMoveCount: 24,
						move: { from: [1, 4], to: [3, 4] },
						boardBefore: [],
						boardAfter: [],
					},
				});
			}

			const whiteFocusEvents = [6, 7, 8, 9, 10, 11, 12].map((ply) => ({
				ply,
				hiddenMs: 2200,
				timestamp: baseTs + (ply - 1) * 12000 + 400,
			}));
			const blackBenignBlur = [
				{ ply: 9, hiddenMs: 1900, timestamp: baseTs + 8 * 12000 + 5500 },
			];

			const mockGames = { recordCheatAnalysis: jest.fn().mockResolvedValue(undefined) };
			const mockEngine = {
				analyzeFen: jest.fn().mockResolvedValue({ bestMove: "e2e4", scoreCp: 20 }),
			};
			const mockDb = {
				from: jest.fn().mockImplementation((table) => {
					if (table === "match_audit_logs") {
						return {
							select: jest.fn().mockReturnThis(),
							eq: jest.fn().mockReturnThis(),
							order: jest.fn().mockResolvedValue({ data: telemetry, error: null }),
							update: jest.fn().mockReturnValue({ eq: jest.fn().mockResolvedValue({ error: null }) }),
						};
					}
					return {
						select: jest.fn().mockReturnThis(),
						eq: jest.fn().mockReturnThis(),
						maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
					};
				}),
			};

			const service = new AntiCheatService({
				db: mockDb,
				engine: mockEngine,
				games: mockGames,
				logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
			});

			const analysis = await service.analyzeGame("game-887", {
				focusLossEvents: {
					white: whiteFocusEvents,
					black: blackBenignBlur,
				},
			});

			expect(analysis.white.tabSwitchCorrelation.flagged).toBe(true);
			expect(analysis.white.antiCheatFlags.some((f) => f.type === TAB_SWITCH_CORRELATION_FLAG)).toBe(true);
			expect(analysis.white.flagged).toBe(true);
			expect(analysis.white.score).toBeGreaterThan(0.5);

			expect(analysis.black.tabSwitchCorrelation.flagged).toBe(false);
			expect(analysis.black.antiCheatFlags.some((f) => f.type === TAB_SWITCH_CORRELATION_FLAG)).toBe(false);
			expect(mockGames.recordCheatAnalysis).toHaveBeenCalledWith("game-887", analysis);
		});
	});
});
