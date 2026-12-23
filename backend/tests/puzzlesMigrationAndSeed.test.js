const { puzzlesData } = require("../database/seeds/seedPuzzles");
const { generateMockMatches, OPENINGS, PLAYERS } = require("../database/seed");
const sampleMatches = require("../database/seeds/sampleMatches.json");

describe("Chess Puzzles Seed & Schema Verification (Issue #321)", () => {
	test("puzzlesData contains exactly 100 tactical puzzles", () => {
		expect(puzzlesData).toBeDefined();
		expect(Array.isArray(puzzlesData)).toBe(true);
		expect(puzzlesData.length).toBe(100);
	});

	test("every puzzle has valid FEN, solution moves, rating, and theme tags", () => {
		for (const puzzle of puzzlesData) {
			expect(typeof puzzle.fen).toBe("string");
			expect(puzzle.fen.length).toBeGreaterThan(10);
			expect(typeof puzzle.solution_moves).toBe("string");
			expect(puzzle.solution_moves.length).toBeGreaterThan(3);
			expect(typeof puzzle.rating).toBe("number");
			expect(puzzle.rating).toBeGreaterThanOrEqual(700);
			expect(Array.isArray(puzzle.theme_tags)).toBe(true);
			expect(puzzle.theme_tags.length).toBeGreaterThan(0);
		}
	});

	test("puzzles span beginner, intermediate, and advanced rating tiers", () => {
		const beginner = puzzlesData.filter((p) => p.rating < 1200);
		const intermediate = puzzlesData.filter((p) => p.rating >= 1200 && p.rating < 1800);
		const advanced = puzzlesData.filter((p) => p.rating >= 1800);

		expect(beginner.length).toBeGreaterThan(15);
		expect(intermediate.length).toBeGreaterThan(15);
		expect(advanced.length).toBeGreaterThan(15);
	});
});

// ── Deterministic verified fixtures (Issue #902) ────────────────────────────
const { Chess } = require("chess.js");
const { PUZZLE_FIXTURES, allPuzzles } = require("../database/seeds/seedPuzzles");

const toMove = (uci) => ({
	from: uci.slice(0, 2),
	to: uci.slice(2, 4),
	promotion: uci.length > 4 ? uci[4] : undefined,
});

/**
 * The attacker is to move: can they force checkmate within `n` of their own
 * moves against every defence? The last ply is checked with SAN "#" markers,
 * which avoids recursing into positions that cannot be the mating one.
 */
function attackerMatesWithin(chess, n) {
	if (n <= 0) return false;
	if (n === 1) return chess.moves().some((m) => m.endsWith("#"));
	return chess.moves().some((m) => {
		chess.move(m);
		const ok = defenderLosesWithin(chess, n - 1);
		chess.undo();
		return ok;
	});
}

/** The defender is to move and must be mated by the attacker within `n` moves whatever they play. */
function defenderLosesWithin(chess, n) {
	if (chess.isCheckmate()) return true;
	if (chess.isGameOver()) return false;
	return chess.moves().every((reply) => {
		chess.move(reply);
		const ok = attackerMatesWithin(chess, n);
		chess.undo();
		return ok;
	});
}

describe("PUZZLE_FIXTURES verified endgame / tactical set (Issue #902)", () => {
	test("contains at least 15 fixtures with unique FENs distinct from the base set", () => {
		expect(PUZZLE_FIXTURES.length).toBeGreaterThanOrEqual(15);
		const fens = allPuzzles.map((p) => p.fen);
		expect(new Set(PUZZLE_FIXTURES.map((p) => p.fen)).size).toBe(PUZZLE_FIXTURES.length);
		const baseFens = new Set(puzzlesData.map((p) => p.fen));
		for (const fixture of PUZZLE_FIXTURES) expect(baseFens.has(fixture.fen)).toBe(false);
		expect(fens.length).toBe(puzzlesData.length + PUZZLE_FIXTURES.length);
	});

	test("ratings span 800-2200 and every required theme is covered", () => {
		const ratings = PUZZLE_FIXTURES.map((p) => p.rating);
		expect(Math.min(...ratings)).toBeLessThanOrEqual(800);
		expect(Math.max(...ratings)).toBeGreaterThanOrEqual(2200);
		const themes = new Set(PUZZLE_FIXTURES.flatMap((p) => p.theme_tags));
		for (const theme of ["endgame", "mateIn2", "mateIn3", "pin", "zugzwang"]) {
			expect(themes.has(theme)).toBe(true);
		}
	});

	test.each(PUZZLE_FIXTURES.map((p) => [p.fen, p]))("fixture %s has a legal solution ending in checkmate", (_fen, puzzle) => {
		const chess = new Chess(puzzle.fen);
		const solver = chess.turn();
		const moves = puzzle.solution_moves.split(" ");

		for (const uci of moves) {
			expect(chess.move(toMove(uci))).toBeTruthy();
		}

		expect(chess.isCheckmate()).toBe(true);
		// The solver delivers mate: it is the opponent who has no moves.
		expect(chess.turn()).not.toBe(solver);

		const depth = Number(puzzle.theme_tags.find((t) => /^mateIn\d$/.test(t)).slice(-1));
		expect(moves.length).toBe(depth * 2 - 1);
	});

	test.each(PUZZLE_FIXTURES.map((p) => [p.fen, p]))("fixture %s has a unique first move that forces mate", (_fen, puzzle) => {
		const depth = Number(puzzle.theme_tags.find((t) => /^mateIn\d$/.test(t)).slice(-1));
		const chess = new Chess(puzzle.fen);
		const winners = chess.moves({ verbose: true }).filter((m) => {
			chess.move(m);
			const ok = defenderLosesWithin(chess, depth - 1);
			chess.undo();
			return ok;
		});
		expect(winners.map((m) => m.lan)).toEqual([puzzle.solution_moves.split(" ")[0]]);
	});
});

describe("seed() idempotency (Issue #902)", () => {
	function loadSeedWithFakeDb() {
		jest.resetModules();
		const table = new Map();
		const upsert = jest.fn(async (rows, opts) => {
			expect(opts).toEqual({ onConflict: "fen", ignoreDuplicates: true });
			for (const row of rows) if (!table.has(row.fen)) table.set(row.fen, row);
			return { data: null, error: null };
		});
		jest.doMock("../config/supabase", () => ({ from: jest.fn(() => ({ upsert })) }));
		const seedModule = require("../database/seeds/seedPuzzles");
		return { table, upsert, ...seedModule };
	}

	afterEach(() => {
		jest.dontMock("../config/supabase");
		jest.restoreAllMocks();
	});

	test("running the seed twice leaves the table unchanged", async () => {
		jest.spyOn(console, "log").mockImplementation(() => {});
		const { seed, table, upsert, allPuzzles: rows } = loadSeedWithFakeDb();

		await seed();
		const afterFirst = JSON.stringify([...table.entries()]);
		const sizeAfterFirst = table.size;

		await seed();
		expect(upsert).toHaveBeenCalledTimes(2);
		expect(table.size).toBe(sizeAfterFirst);
		expect(JSON.stringify([...table.entries()])).toBe(afterFirst);
		expect(sizeAfterFirst).toBe(new Set(rows.map((r) => r.fen)).size);
	});

	test("every seeded row carries only chess_puzzles columns", () => {
		const allowed = new Set(["fen", "solution_moves", "rating", "rating_deviation", "theme_tags"]);
		for (const row of PUZZLE_FIXTURES) {
			expect(Object.keys(row).every((k) => allowed.has(k))).toBe(true);
		}
	});
});

describe("Realistic Historical Match Seed Generator (Issue #796)", () => {
	test("sampleMatches contains exactly 10 classic master opening lines with standard PGN and ECO codes", () => {
		expect(sampleMatches).toBeDefined();
		expect(Array.isArray(sampleMatches)).toBe(true);
		expect(sampleMatches.length).toBe(10);

		for (const opening of sampleMatches) {
			expect(typeof opening.name).toBe("string");
			expect(opening.name.length).toBeGreaterThan(0);
			expect(typeof opening.eco).toBe("string");
			expect(/^[A-E]\d{2}$/.test(opening.eco)).toBe(true);
			expect(typeof opening.pgn).toBe("string");
			expect(opening.pgn.length).toBeGreaterThan(10);
			expect(Array.isArray(opening.moves)).toBe(true);
			expect(opening.moves.length).toBeGreaterThanOrEqual(6);
			for (const m of opening.moves) {
				expect(m.from).toHaveProperty("file");
				expect(m.from).toHaveProperty("rank");
				expect(m.to).toHaveProperty("file");
				expect(m.to).toHaveProperty("rank");
				expect(typeof m.fen).toBe("string");
				expect(m.fen.length).toBeGreaterThan(15);
			}
		}
	});

	test("generateMockMatches produces 100 completed matches with realistic outcome distribution", () => {
		const matches = generateMockMatches(PLAYERS, 100);
		expect(matches.length).toBe(100);

		const whiteWins = matches.filter((m) => m.winner === "white" && !m.is_draw);
		const blackWins = matches.filter((m) => m.winner === "black" && !m.is_draw);
		const draws = matches.filter((m) => m.is_draw && m.winner === "draw");

		// Exactly ~45% white wins, ~40% black wins, ~15% draws
		expect(whiteWins.length).toBe(45);
		expect(blackWins.length).toBe(40);
		expect(draws.length).toBe(15);
	});

	test("seeded matches contain valid PGN, FEN, moves, and timestamps across the last 30 days", () => {
		const matches = generateMockMatches(PLAYERS, 100);
		const now = Date.now();
		const thirtyOneDaysAgo = now - 31 * 24 * 60 * 60 * 1000;

		for (const match of matches) {
			expect(match.status).toBe("completed");
			expect(match.game_code).toMatch(/^SEEDM\d{5}$/);
			expect(match.pgn).toContain("[Event ");
			expect(match.pgn).toContain("[ECO ");
			expect(match.board_state).toBeDefined();
			expect(typeof match.board_state.fen).toBe("string");
			expect(match.moves.length).toBeGreaterThan(0);

			const startedAt = new Date(match.game_started_at).getTime();
			const endedAt = new Date(match.ended_at).getTime();
			expect(startedAt).toBeGreaterThanOrEqual(thirtyOneDaysAgo);
			expect(startedAt).toBeLessThanOrEqual(now);
			expect(endedAt).toBeGreaterThanOrEqual(startedAt);
		}
	});

	test("players simulated span ratings between 1100 and 2200", () => {
		expect(PLAYERS.length).toBeGreaterThanOrEqual(5);
		const minRating = Math.min(...PLAYERS.map((p) => p.elo_rating || 1500));
		const maxRating = Math.max(...PLAYERS.map((p) => p.elo_rating || 1500));
		expect(minRating).toBeLessThanOrEqual(1200);
		expect(maxRating).toBeGreaterThanOrEqual(2100);
	});
});
