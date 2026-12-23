import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
	EngineController,
	configureEngine,
	applyEngineOptions,
	resolveHashCapMb,
	DEFAULT_IDLE_TIMEOUT_MS,
	DEFAULT_SEARCH_TIMEOUT_MS,
	type UciEngine,
	type EngineResponse,
} from "../src/workers/engineController";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";

describe("EngineController", () => {
	let commands: string[];
	let emitted: EngineResponse[];
	let controller: EngineController;

	const evaluations = () =>
		emitted.flatMap((m) => (m.type === "evaluation" ? [m.evaluation] : []));

	function boot() {
		controller.start();
		controller.handleEngineOutput("id name Stockfish\nuciok");
		controller.handleEngineOutput("readyok");
	}

	beforeEach(() => {
		commands = [];
		emitted = [];
		controller = new EngineController(
			{ postMessage: (cmd) => commands.push(cmd) },
			(msg) => emitted.push(msg),
		);
	});

	it("performs the UCI handshake and reports readiness once", () => {
		boot();
		controller.handleEngineOutput("readyok");

		expect(commands).toEqual(["uci", "isready"]);
		expect(emitted).toEqual([{ type: "ready" }]);
	});

	it("queues positions requested before the engine is ready", () => {
		controller.start();
		controller.handleRequest({ type: "evaluate", fen: START });
		expect(commands).toEqual(["uci"]);

		controller.handleEngineOutput("uciok");
		controller.handleEngineOutput("readyok");
		expect(commands).toEqual(["uci", "isready", `position fen ${START}`, "go depth 12"]);
	});

	it("honours a custom depth", () => {
		boot();
		controller.handleRequest({ type: "evaluate", fen: START, depth: 18 });
		expect(commands.at(-1)).toBe("go depth 18");
	});

	it("streams evaluations and emits a final result on bestmove", () => {
		boot();
		controller.handleRequest({ type: "evaluate", fen: START });

		controller.handleEngineOutput("info depth 1 score cp 20 pv e2e4");
		controller.handleEngineOutput("info depth 5 currmove d2d4 currmovenumber 2");
		controller.handleEngineOutput("info depth 12 multipv 1 score cp 35 nodes 1000 pv d2d4 d7d5");
		controller.handleEngineOutput("bestmove d2d4 ponder d7d5");

		expect(evaluations()).toEqual([
			{ fen: START, depth: 1, scoreCp: 20, mate: null, bestMove: "e2e4", final: false },
			{ fen: START, depth: 12, scoreCp: 35, mate: null, bestMove: "d2d4", final: false },
			{ fen: START, depth: 12, scoreCp: 35, mate: null, bestMove: "d2d4", final: true },
		]);
	});

	it("converts Black-to-move scores to White's perspective", () => {
		boot();
		controller.handleRequest({ type: "evaluate", fen: AFTER_E4 });
		controller.handleEngineOutput("info depth 10 score cp -40 pv e7e5");
		controller.handleEngineOutput("info depth 11 score mate 3 pv d8h4");

		expect(evaluations().map((e) => [e.scoreCp, e.mate])).toEqual([
			[40, null],
			[-100_000, -3],
		]);
	});

	it("ignores bound scores and secondary PV lines", () => {
		boot();
		controller.handleRequest({ type: "evaluate", fen: START });
		controller.handleEngineOutput("info depth 9 score cp 90 lowerbound");
		controller.handleEngineOutput("info depth 9 multipv 2 score cp -10 pv a2a3");
		expect(evaluations()).toHaveLength(0);
	});

	it("stops a running search when a new position arrives and discards its output", () => {
		boot();
		controller.handleRequest({ type: "evaluate", fen: START });
		controller.handleEngineOutput("info depth 4 score cp 25 pv e2e4");

		controller.handleRequest({ type: "evaluate", fen: AFTER_E4 });
		expect(commands.at(-1)).toBe("stop");

		// Output from the stopped search is ignored.
		controller.handleEngineOutput("info depth 5 score cp 30 pv e2e4");
		controller.handleEngineOutput("bestmove e2e4");

		expect(commands.slice(-2)).toEqual([`position fen ${AFTER_E4}`, "go depth 12"]);
		expect(evaluations().filter((e) => e.final)).toHaveLength(0);
		expect(evaluations().every((e) => e.fen === START && e.depth === 4)).toBe(true);
	});

	it("only searches the newest of several rapid positions", () => {
		boot();
		controller.handleRequest({ type: "evaluate", fen: START });
		controller.handleRequest({ type: "evaluate", fen: "fen-2" });
		controller.handleRequest({ type: "evaluate", fen: AFTER_E4 });

		expect(commands.filter((c) => c === "stop")).toHaveLength(1);
		controller.handleEngineOutput("bestmove e2e4");
		expect(commands.filter((c) => c.startsWith("position"))).toEqual([
			`position fen ${START}`,
			`position fen ${AFTER_E4}`,
		]);
	});

	it("does not restart a search for the position already being evaluated", () => {
		boot();
		controller.handleRequest({ type: "evaluate", fen: START });
		controller.handleRequest({ type: "evaluate", fen: START });
		expect(commands).not.toContain("stop");
	});

	it("pauses on stop without emitting a final result", () => {
		boot();
		controller.handleRequest({ type: "evaluate", fen: START });
		controller.handleEngineOutput("info depth 6 score cp 25 pv e2e4");

		controller.handleRequest({ type: "stop" });
		expect(commands.at(-1)).toBe("stop");
		controller.handleEngineOutput("bestmove e2e4");

		expect(evaluations().some((e) => e.final)).toBe(false);
		expect(commands.filter((c) => c.startsWith("go"))).toHaveLength(1);
	});

	it("ignores stop requests while idle", () => {
		boot();
		controller.handleRequest({ type: "stop" });
		expect(commands).toEqual(["uci", "isready"]);
	});

	it("reports checkmate positions with no best move", () => {
		const mated = "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3";
		boot();
		controller.handleRequest({ type: "evaluate", fen: mated });
		controller.handleEngineOutput("info depth 0 score mate 0");
		controller.handleEngineOutput("bestmove (none)");

		expect(evaluations().at(-1)).toEqual({
			fen: mated,
			depth: 0,
			scoreCp: -100_000,
			mate: 0,
			bestMove: null,
			final: true,
		});
	});

	it("configures depth and multi-pv options correctly", () => {
		boot();
		controller.setMultiPv(3);
		expect(commands).toContain("setoption name MultiPV value 3");

		controller.setDepth(20);
		controller.handleRequest({ type: "evaluate", fen: START });
		expect(commands.at(-1)).toBe("go depth 20");
	});

	it("supports configureEngine helper", () => {
		boot();
		const testCommands: string[] = [];
		configureEngine(18, 2, { postMessage: (cmd) => testCommands.push(cmd) });
		expect(testCommands).toEqual(["setoption name MultiPV value 2", "go depth 18"]);
	});

	it("parses info lines with depth, seldepth, multipv, nps, and pv to emit EngineMetrics", () => {
		boot();
		controller.setMultiPv(2);
		controller.handleRequest({ type: "evaluate", fen: START });

		controller.handleEngineOutput(
			"info depth 14 seldepth 20 multipv 1 score cp 45 nps 750000 pv e2e4 e7e5",
		);

		const evals = evaluations();
		expect(evals).toHaveLength(1);
		expect(evals[0].depth).toBe(14);
		expect(evals[0].seldepth).toBe(20);
		expect(evals[0].nps).toBe(750000);
		expect(evals[0].metrics).toEqual({
			depth: 14,
			seldepth: 20,
			score: { type: "cp", value: 45 },
			multipv: 1,
			nps: 750000,
			pv: ["e2e4", "e7e5"],
		});

		// Emits secondary PV line when multiPv >= 2
		controller.handleEngineOutput(
			"info depth 14 seldepth 19 multipv 2 score cp 30 nps 750000 pv d2d4 d7d5",
		);
		expect(evaluations()).toHaveLength(2);
		expect(evaluations()[1].multipv).toBe(2);
		expect(evaluations()[1].bestMove).toBe("d2d4");
	});

	it("transmits UCI options for Threads and Hash when options change (Issue #795)", () => {
		boot();
		controller.handleRequest({ type: "setThreads", threads: 3 });
		expect(commands.at(-1)).toBe("setoption name Threads value 3");

		controller.handleRequest({ type: "setHash", hashSizeMb: 64 });
		expect(commands.at(-1)).toBe("setoption name Hash value 64");

		controller.handleRequest({
			type: "setOptions",
			options: { threads: 2, hashSizeMb: 32, maxDepth: 22 },
		});
		expect(commands).toContain("setoption name Threads value 2");
		expect(commands).toContain("setoption name Hash value 32");
	});

	it("clamps depth between 10 and 25 (Issue #795)", () => {
		boot();
		controller.handleRequest({ type: "evaluate", fen: START, depth: 30 });
		expect(commands.at(-1)).toBe("go depth 25");

		controller.handleRequest({ type: "evaluate", fen: AFTER_E4, depth: 5 });
		// After stopping, starts with depth clamped to 10
		controller.handleEngineOutput("bestmove e2e4");
		expect(commands.at(-1)).toBe("go depth 10");
	});

	it("applyEngineOptions sends expected UCI option commands (Issue #795)", () => {
		const testCommands: string[] = [];
		const fakeWorker = { postMessage: (cmd: string) => testCommands.push(cmd) };
		applyEngineOptions(fakeWorker, { maxDepth: 20, threads: 4, hashSizeMb: 64 });
		expect(testCommands).toEqual([
			"setoption name Threads value 4",
			"setoption name Hash value 64",
		]);
	});
});

describe("EngineController lifecycle: idle termination, watchdog, Hash cap", () => {
	interface FakeEngine extends UciEngine {
		commands: string[];
		terminated: boolean;
	}

	let engines: FakeEngine[];
	let emitted: EngineResponse[];
	let controller: EngineController;
	let created: EngineController[];

	function makeEngine(): FakeEngine {
		const engine: FakeEngine = {
			commands: [],
			terminated: false,
			postMessage(cmd) {
				engine.commands.push(cmd);
			},
			terminate() {
				engine.terminated = true;
			},
		};
		engines.push(engine);
		return engine;
	}

	const current = () => engines[engines.length - 1];

	function handshake() {
		controller.handleEngineOutput("uciok");
		controller.handleEngineOutput("readyok");
	}

	function make(options: Partial<ConstructorParameters<typeof EngineController>[2]> = {}) {
		controller = new EngineController(makeEngine(), (m) => emitted.push(m), {
			spawnEngine: makeEngine,
			...options,
		});
		created.push(controller);
		controller.start();
		handshake();
	}

	beforeEach(() => {
		vi.useFakeTimers();
		engines = [];
		emitted = [];
		created = [];
	});

	afterEach(() => {
		created.forEach((c) => c.dispose());
		vi.useRealTimers();
	});

	it("exposes sensible defaults", () => {
		expect(DEFAULT_IDLE_TIMEOUT_MS).toBe(120_000);
		expect(DEFAULT_SEARCH_TIMEOUT_MS).toBeGreaterThan(0);
	});

	it("terminates the worker after the idle timeout", () => {
		make();
		expect(engines).toHaveLength(1);

		vi.advanceTimersByTime(DEFAULT_IDLE_TIMEOUT_MS - 1);
		expect(engines[0].terminated).toBe(false);

		vi.advanceTimersByTime(1);
		expect(engines[0].terminated).toBe(true);
		expect(controller.isSuspended).toBe(true);
	});

	it("honours a custom idleTimeoutMs", () => {
		make({ idleTimeoutMs: 5_000 });
		vi.advanceTimersByTime(5_000);
		expect(engines[0].terminated).toBe(true);
	});

	it("does not terminate while a search is running and restarts the idle clock afterwards", () => {
		make({ idleTimeoutMs: 1_000, searchTimeoutMs: 0 });
		controller.handleRequest({ type: "evaluate", fen: START });

		vi.advanceTimersByTime(10_000);
		expect(engines[0].terminated).toBe(false);

		controller.handleEngineOutput("bestmove e2e4");
		vi.advanceTimersByTime(999);
		expect(engines[0].terminated).toBe(false);
		vi.advanceTimersByTime(1);
		expect(engines[0].terminated).toBe(true);
	});

	it("resets the idle clock on every request", () => {
		make({ idleTimeoutMs: 1_000, searchTimeoutMs: 0 });
		vi.advanceTimersByTime(900);
		controller.handleRequest({ type: "stop" });
		vi.advanceTimersByTime(900);
		expect(engines[0].terminated).toBe(false);
		vi.advanceTimersByTime(100);
		expect(engines[0].terminated).toBe(true);
	});

	it("respawns transparently on the next evaluate and replays stored options", () => {
		make({ idleTimeoutMs: 1_000 });
		controller.handleRequest({ type: "setThreads", threads: 2 });
		controller.handleRequest({ type: "setHash", hashSizeMb: 32 });
		controller.handleRequest({ type: "setMultiPv", lines: 3 });
		vi.advanceTimersByTime(1_000);
		expect(controller.isSuspended).toBe(true);

		controller.handleRequest({ type: "evaluate", fen: AFTER_E4 });
		expect(engines).toHaveLength(2);
		expect(controller.isSuspended).toBe(false);
		expect(current().commands).toEqual(["uci"]);

		handshake();
		expect(current().commands).toEqual([
			"uci",
			"setoption name Threads value 2",
			"setoption name Hash value 32",
			"setoption name MultiPV value 3",
			"isready",
			`position fen ${AFTER_E4}`,
			"go depth 12",
		]);
		expect(emitted.filter((m) => m.type === "ready")).toHaveLength(2);
	});

	it("does not respawn for a stop request or when no engine was requested", () => {
		make({ idleTimeoutMs: 1_000 });
		vi.advanceTimersByTime(1_000);
		controller.handleRequest({ type: "stop" });
		controller.handleRequest({ type: "setThreads", threads: 3 });
		expect(engines).toHaveLength(1);
		expect(controller.isSuspended).toBe(true);
	});

	it("never terminates when no spawnEngine factory is supplied", () => {
		const engine = makeEngine();
		controller = new EngineController(engine, (m) => emitted.push(m));
		controller.start();
		handshake();
		vi.advanceTimersByTime(DEFAULT_IDLE_TIMEOUT_MS * 5);
		expect(engine.terminated).toBe(false);
	});

	it("restarts the worker and reports an error when a search hangs", () => {
		make({ searchTimeoutMs: 2_000, idleTimeoutMs: 0 });
		controller.handleRequest({ type: "evaluate", fen: START });
		vi.advanceTimersByTime(1_999);
		expect(engines[0].terminated).toBe(false);

		vi.advanceTimersByTime(1);
		expect(engines[0].terminated).toBe(true);
		expect(emitted.some((m) => m.type === "error")).toBe(true);
		expect(engines).toHaveLength(2);
		expect(current().commands).toEqual(["uci"]);

		// The replacement engine serves the next request normally.
		handshake();
		controller.handleRequest({ type: "evaluate", fen: AFTER_E4 });
		expect(current().commands.at(-1)).toBe("go depth 12");
	});

	it("restarts when the engine never acknowledges a stop", () => {
		make({ searchTimeoutMs: 2_000, idleTimeoutMs: 0 });
		controller.handleRequest({ type: "evaluate", fen: START });
		vi.advanceTimersByTime(1_000);
		controller.handleRequest({ type: "evaluate", fen: AFTER_E4 });
		expect(engines[0].commands).toContain("stop");

		vi.advanceTimersByTime(1_000);
		expect(engines[0].terminated).toBe(true);
		expect(engines).toHaveLength(2);
	});

	it("cancels the watchdog when the search finishes in time", () => {
		make({ searchTimeoutMs: 2_000, idleTimeoutMs: 0 });
		controller.handleRequest({ type: "evaluate", fen: START });
		controller.handleEngineOutput("bestmove e2e4");
		vi.advanceTimersByTime(10_000);
		expect(engines[0].terminated).toBe(false);
		expect(emitted.some((m) => m.type === "error")).toBe(false);
	});

	it("caps the Hash option at the configured ceiling", () => {
		make({ maxHashMb: 16, idleTimeoutMs: 0 });
		expect(engines[0].commands).toContain("setoption name Hash value 16");

		controller.handleRequest({ type: "setHash", hashSizeMb: 64 });
		expect(engines[0].commands.at(-1)).toBe("setoption name Hash value 16");
		expect(controller.getSettings().hashSizeMb).toBe(16);
	});

	it("allows larger Hash sizes up to the desktop ceiling", () => {
		make({ maxHashMb: 64, idleTimeoutMs: 0 });
		controller.handleRequest({ type: "setHash", hashSizeMb: 64 });
		expect(controller.getSettings().hashSizeMb).toBe(64);
	});

	describe("resolveHashCapMb", () => {
		const desktopUa = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
		const nav = (o: Record<string, unknown>) => o as unknown as Navigator;

		it("uses 16 MB on low-memory devices", () => {
			expect(resolveHashCapMb(nav({ deviceMemory: 4, userAgent: desktopUa }))).toBe(16);
			expect(resolveHashCapMb(nav({ deviceMemory: 2, userAgent: desktopUa }))).toBe(16);
		});

		it("treats unknown device memory as 4 GB", () => {
			expect(resolveHashCapMb(nav({ userAgent: desktopUa }))).toBe(16);
		});

		it("uses 16 MB on mobile regardless of memory", () => {
			expect(
				resolveHashCapMb(nav({ deviceMemory: 8, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)" })),
			).toBe(16);
			expect(resolveHashCapMb(nav({ deviceMemory: 8, userAgent: desktopUa, userAgentData: { mobile: true } }))).toBe(16);
		});

		it("uses 64 MB on desktop with more than 4 GB", () => {
			expect(resolveHashCapMb(nav({ deviceMemory: 8, userAgent: desktopUa }))).toBe(64);
		});
	});
});
