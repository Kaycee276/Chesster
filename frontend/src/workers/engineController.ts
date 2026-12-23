import {
	fenSideToMove,
	parseUciInfo,
	toWhitePerspective,
	type EngineEvaluation,
	type EngineMetrics,
} from "../utils/engineEvaluation";
import {
	type EngineSettings,
	applyEngineOptions,
} from "../utils/analysisPreferences";

export type { EngineMetrics, EngineSettings };
export { applyEngineOptions };

export const DEFAULT_SEARCH_DEPTH = 12;

/** Messages sent from the UI thread to the Stockfish worker. */
export type EngineRequest =
	| { type: "evaluate"; fen: string; depth?: number }
	| { type: "stop" }
	| { type: "setDepth"; depth: number }
	| { type: "setMultiPv"; lines: number }
	| { type: "configure"; depth: number; multiPv: number }
	| { type: "setOptions"; options: Partial<EngineSettings> }
	| { type: "setThreads"; threads: number }
	| { type: "setHash"; hashSizeMb: number };

/** Messages sent from the Stockfish worker back to the UI thread. */
export type EngineResponse =
	| { type: "ready" }
	| { type: "evaluation"; evaluation: EngineEvaluation }
	| { type: "metrics"; metrics: EngineMetrics }
	| { type: "error"; message: string };

/** Minimal UCI engine surface: accepts one UCI command per call. */
export interface UciEngine {
	postMessage(command: string): void;
	/** Kills the underlying worker and frees its WASM heap. */
	terminate?(): void;
}

/** Terminate the engine after this long without any evaluation request. */
export const DEFAULT_IDLE_TIMEOUT_MS = 120_000;
/** Give up on a single search that has produced no `bestmove` after this long. */
export const DEFAULT_SEARCH_TIMEOUT_MS = 60_000;
/** Hash ceiling (MB) for low-memory and mobile devices. */
export const LOW_MEMORY_HASH_MB = 16;
/** Hash ceiling (MB) for desktop-class devices. */
export const DESKTOP_HASH_MB = 64;

type NavigatorWithHints = Navigator & {
	deviceMemory?: number;
	userAgentData?: { mobile?: boolean };
};

/**
 * Picks the largest safe UCI `Hash` size: 16 MB on mobile browsers or devices
 * reporting 4 GB of RAM or less (an unknown value is treated as 4 GB), and
 * 64 MB otherwise.
 */
export function resolveHashCapMb(nav?: NavigatorWithHints | null): number {
	const target = nav ?? (typeof navigator !== "undefined" ? (navigator as NavigatorWithHints) : null);
	if (!target) return LOW_MEMORY_HASH_MB;
	const deviceMemoryGb = target.deviceMemory ?? 4;
	const isMobile =
		target.userAgentData?.mobile ?? /Android|iPhone|iPad|iPod|Mobi/i.test(target.userAgent ?? "");
	return deviceMemoryGb <= 4 || isMobile ? LOW_MEMORY_HASH_MB : DESKTOP_HASH_MB;
}

export interface EngineControllerOptions {
	/**
	 * Creates a fresh engine. Required for idle termination and watchdog
	 * restarts, which tear the worker down and respawn it on demand. The
	 * factory is responsible for routing the new engine's output to
	 * `handleEngineOutput`.
	 */
	spawnEngine?: () => UciEngine;
	/** Terminate the worker after this many idle ms; `0` disables. */
	idleTimeoutMs?: number;
	/** Abort a search that has not finished after this many ms; `0` disables. */
	searchTimeoutMs?: number;
	/** Ceiling for the UCI Hash option in MB. When set, the cap is also sent at startup. */
	maxHashMb?: number;
}

interface Search {
	fen: string;
	depth: number;
}

let activeWorker: UciEngine | null = null;

export function setActiveWorker(worker: UciEngine | null) {
	activeWorker = worker;
}

export function configureEngine(depth: number, multiPv: number, worker?: UciEngine) {
	const target = worker ?? activeWorker;
	if (target) {
		target.postMessage(`setoption name MultiPV value ${multiPv}`);
		target.postMessage(`go depth ${depth}`);
	}
}

/**
 * Drives a UCI engine for continuous position evaluation.
 *
 * Only one search runs at a time. When a new position arrives mid-search the
 * running search is stopped and its output discarded; the newest position
 * starts as soon as the engine acknowledges the stop with `bestmove`. Scores
 * are converted to White's perspective before being emitted.
 */
export class EngineController {
	private engine: UciEngine;
	private readonly emit: (message: EngineResponse) => void;
	private ready = false;
	private current: Search | null = null;
	private pending: Search | null = null;
	private stopping = false;
	private latest: EngineEvaluation | null = null;
	private defaultDepth = DEFAULT_SEARCH_DEPTH;
	private multiPv = 1;
	private threads = 1;
	private hashSizeMb = 16;
	private maxDepth = 25;
	private terminated = false;
	private respawning = false;
	private idleTimer: ReturnType<typeof setTimeout> | null = null;
	private searchTimer: ReturnType<typeof setTimeout> | null = null;
	private readonly spawnEngine?: () => UciEngine;
	private readonly idleTimeoutMs: number;
	private readonly searchTimeoutMs: number;
	private readonly maxHashMb: number;
	private readonly sendInitialHash: boolean;

	constructor(
		engine: UciEngine,
		emit: (message: EngineResponse) => void,
		options: EngineControllerOptions = {},
	) {
		this.engine = engine;
		this.emit = emit;
		this.spawnEngine = options.spawnEngine;
		this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
		this.searchTimeoutMs = options.searchTimeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS;
		this.maxHashMb = options.maxHashMb ?? DESKTOP_HASH_MB;
		this.sendInitialHash = options.maxHashMb !== undefined;
		this.hashSizeMb = Math.min(this.hashSizeMb, this.maxHashMb);
		setActiveWorker(engine);
	}

	start(): void {
		this.send("uci");
	}

	/** Stops timers and terminates the engine; the controller is unusable afterwards. */
	dispose(): void {
		this.clearIdleTimer();
		this.clearSearchTimer();
		this.current = null;
		this.pending = null;
		this.terminateEngine();
	}

	/** True while the engine has been shut down and will respawn on the next request. */
	get isSuspended(): boolean {
		return this.terminated;
	}

	private send(command: string): void {
		if (this.terminated) return;
		this.engine.postMessage(command);
	}

	private clearIdleTimer(): void {
		if (this.idleTimer !== null) {
			clearTimeout(this.idleTimer);
			this.idleTimer = null;
		}
	}

	private clearSearchTimer(): void {
		if (this.searchTimer !== null) {
			clearTimeout(this.searchTimer);
			this.searchTimer = null;
		}
	}

	/** (Re)arms the idle timer when nothing is running or queued. */
	private scheduleIdle(): void {
		this.clearIdleTimer();
		if (!this.spawnEngine || this.idleTimeoutMs <= 0 || this.terminated) return;
		if (!this.ready || this.current || this.pending) return;
		this.idleTimer = setTimeout(() => {
			this.idleTimer = null;
			if (this.current || this.pending) return;
			this.terminateEngine();
		}, this.idleTimeoutMs);
	}

	private armSearchWatchdog(): void {
		this.clearSearchTimer();
		if (!this.spawnEngine || this.searchTimeoutMs <= 0) return;
		this.searchTimer = setTimeout(() => {
			this.searchTimer = null;
			this.handleSearchTimeout();
		}, this.searchTimeoutMs);
	}

	private handleSearchTimeout(): void {
		if (!this.current) return;
		this.emit({ type: "error", message: "Engine search timed out; restarting engine" });
		// Drop the hung search and anything queued behind it, then bring up a
		// clean worker so later requests are served normally.
		this.current = null;
		this.pending = null;
		this.latest = null;
		this.stopping = false;
		this.terminateEngine();
		this.respawn();
	}

	private terminateEngine(): void {
		this.clearIdleTimer();
		this.clearSearchTimer();
		if (this.terminated) return;
		this.terminated = true;
		this.ready = false;
		this.current = null;
		this.stopping = false;
		this.latest = null;
		try {
			this.engine.terminate?.();
		} catch {
			// The worker is being discarded; a failing terminate() is not actionable.
		}
		setActiveWorker(null);
	}

	/** Spawns a fresh engine and replays the UCI handshake and stored options. */
	private respawn(): void {
		if (!this.spawnEngine || !this.terminated) return;
		this.engine = this.spawnEngine();
		this.terminated = false;
		this.ready = false;
		this.respawning = true;
		setActiveWorker(this.engine);
		this.send("uci");
	}

	setDepth(depth: number): void {
		const clamped = Math.max(10, Math.min(this.maxDepth, depth));
		this.defaultDepth = clamped;
		if (this.current && !this.stopping && this.current.depth !== clamped) {
			const fen = this.current.fen;
			this.pending = { fen, depth: clamped };
			this.stopCurrent();
		}
	}

	setThreads(threads: number): void {
		const clamped = Math.max(1, Math.min(4, threads));
		this.threads = clamped;
		this.send(`setoption name Threads value ${clamped}`);
	}

	setHash(hashSizeMb: number): void {
		const allowed = [16, 32, 64].includes(hashSizeMb) ? hashSizeMb : 16;
		const clamped = Math.min(allowed, this.maxHashMb);
		this.hashSizeMb = clamped;
		this.send(`setoption name Hash value ${clamped}`);
	}

	getSettings(): EngineSettings {
		return {
			maxDepth: this.defaultDepth,
			threads: this.threads,
			hashSizeMb: this.hashSizeMb,
		};
	}

	setOptions(options: Partial<EngineSettings>): void {
		if (options.threads !== undefined) {
			this.setThreads(options.threads);
		}
		if (options.hashSizeMb !== undefined) {
			this.setHash(options.hashSizeMb);
		}
		if (options.maxDepth !== undefined) {
			this.setDepth(options.maxDepth);
		}
	}

	setMultiPv(lines: number): void {
		this.multiPv = lines;
		this.send(`setoption name MultiPV value ${lines}`);
		if (this.current && !this.stopping) {
			const { fen, depth } = this.current;
			this.pending = { fen, depth };
			this.stopCurrent();
		}
	}

	configureEngine(depth: number, multiPv: number): void {
		this.setMultiPv(multiPv);
		this.setDepth(depth);
	}

	handleRequest(request: EngineRequest): void {
		this.clearIdleTimer();
		// Wake a suspended engine only for requests that need to run a search.
		if (this.terminated && request.type !== "stop") {
			if (request.type === "evaluate" || request.type === "configure") this.respawn();
		}
		this.dispatchRequest(request);
		this.scheduleIdle();
	}

	private dispatchRequest(request: EngineRequest): void {
		if (request.type === "evaluate") {
			const requestedDepth = request.depth ?? this.defaultDepth;
			const depth = Math.max(10, Math.min(this.maxDepth, requestedDepth));
			const current = this.current;
			// Already searching this exact position: let the search continue.
			if (current && !this.stopping && current.fen === request.fen && current.depth === depth) {
				this.pending = null;
				return;
			}
			this.pending = { fen: request.fen, depth };
			if (current) this.stopCurrent();
			else this.startPending();
		} else if (request.type === "stop") {
			this.pending = null;
			if (this.current) this.stopCurrent();
		} else if (request.type === "setDepth") {
			this.setDepth(request.depth);
		} else if (request.type === "setMultiPv") {
			this.setMultiPv(request.lines);
		} else if (request.type === "configure") {
			this.configureEngine(request.depth, request.multiPv);
		} else if (request.type === "setOptions") {
			this.setOptions(request.options);
		} else if (request.type === "setThreads") {
			this.setThreads(request.threads);
		} else if (request.type === "setHash") {
			this.setHash(request.hashSizeMb);
		}
	}

	/** Feeds raw engine output (may contain several newline-separated lines). */
	handleEngineOutput(output: string): void {
		for (const line of output.split("\n")) {
			this.handleEngineLine(line.trim());
		}
	}

	private handleEngineLine(line: string): void {
		if (line === "uciok") {
			if (this.respawning) {
				this.respawning = false;
				this.send(`setoption name Threads value ${this.threads}`);
				this.send(`setoption name Hash value ${this.hashSizeMb}`);
				this.send(`setoption name MultiPV value ${this.multiPv}`);
			} else if (this.sendInitialHash) {
				this.send(`setoption name Hash value ${this.hashSizeMb}`);
			}
			this.send("isready");
		} else if (line === "readyok") {
			if (this.ready) return;
			this.ready = true;
			this.emit({ type: "ready" });
			this.startPending();
			this.scheduleIdle();
		} else if (line.startsWith("info ")) {
			this.handleInfo(line);
		} else if (line.startsWith("bestmove")) {
			this.handleBestMove(line);
		}
	}

	private handleInfo(line: string): void {
		if (!this.current || this.stopping) return;

		const info = parseUciInfo(line);
		// Bound scores come from aspiration re-searches and would make the bar
		// jitter; secondary PV lines are ignored if multiPv is 1 or beyond configured lines.
		if (!info || info.bound) return;
		if (info.multipv > this.multiPv) return;

		const whiteScore = toWhitePerspective(info.score, fenSideToMove(this.current.fen));
		const metrics: EngineMetrics = {
			depth: info.depth,
			seldepth: info.seldepth ?? info.depth,
			score: info.score,
			multipv: info.multipv,
			nps: info.nps ?? 0,
			pv: info.pv,
		};

		const evaluation: EngineEvaluation = {
			fen: this.current.fen,
			depth: info.depth,
			...whiteScore,
			bestMove: info.pv[0] ?? null,
			final: false,
		};

		if (info.seldepth !== undefined) evaluation.seldepth = info.seldepth;
		if (info.nps !== undefined) evaluation.nps = info.nps;
		if (info.multipv > 1) evaluation.multipv = info.multipv;
		if (info.pv.length > 0 && (info.seldepth !== undefined || info.nps !== undefined || info.multipv > 1)) {
			evaluation.pv = info.pv;
		}
		if (info.seldepth !== undefined || info.nps !== undefined || info.multipv > 1) {
			evaluation.metrics = metrics;
		}

		if (info.multipv === 1) {
			this.latest = evaluation;
		}

		this.emit({ type: "evaluation", evaluation });
		if (info.seldepth !== undefined || info.nps !== undefined) {
			this.emit({ type: "metrics", metrics });
		}
	}

	private handleBestMove(line: string): void {
		const finished = this.current;
		const wasStopped = this.stopping;
		const latest = this.latest;

		this.current = null;
		this.stopping = false;
		this.latest = null;
		this.clearSearchTimer();

		if (finished && !wasStopped && latest) {
			const move = line.split(/\s+/)[1];
			this.emit({
				type: "evaluation",
				evaluation: {
					...latest,
					bestMove: move && move !== "(none)" ? move : null,
					final: true,
				},
			});
		}

		this.startPending();
		this.scheduleIdle();
	}

	private stopCurrent(): void {
		if (this.stopping) return;
		this.stopping = true;
		this.send("stop");
	}

	private startPending(): void {
		if (!this.ready || this.current || !this.pending) return;

		this.current = this.pending;
		this.pending = null;
		this.latest = null;
		this.send(`position fen ${this.current.fen}`);
		this.send(`go depth ${this.current.depth}`);
		this.armSearchWatchdog();
	}
}
