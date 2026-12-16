const { parentPort, workerData, isMainThread } = require("worker_threads");
const { spawn } = require("child_process");
const chessEngine = require("../services/chessEngine");
const { parseUciMove, toUciMove, pickHeuristicMove, getLegalMoves } = require("../services/botHeuristics");

/**
 * Stockfish worker thread (Issue #241).
 *
 * Each worker in botService's BotWorkerPool owns one long-lived UCI engine
 * process and answers one move request at a time. Everything CPU-bound
 * about picking a bot move (engine I/O parsing and the heuristic fallback's
 * legal-move enumeration) happens here, off the main event loop.
 *
 * Protocol with the pool:
 *   in:  { type: "task", id, payload: { fen, board, turn, lastMove, skillLevel, depth, moveTimeMs, deadline } }
 *        { type: "task", id, payload: { kind: "analyze", fen, depth, deadline } } -> result { bestMove, scoreCp }
 *        { type: "task", id, payload: { kind: "analyze-multipv", fen, depth, multiPv, deadline } } -> result { bestMove, depth, multiPv, lines }
 *        (`deadline` is an absolute Date.now() timestamp set by the pool)
 *   out: { type: "result", id, result } | { type: "result", id, error: { message, code } }
 *   out: { type: "engine-pid", pid }   (pid of the engine process, null once it is gone)
 */

// If the engine binary cannot be started at all (e.g. not installed), don't
// try to spawn it again on every request; retry after this cooldown.
const ENGINE_RETRY_COOLDOWN_MS = 30000;
// Portion of a task's time budget reserved for the heuristic fallback plus
// messaging, so a hanging engine is killed early enough to still answer.
const FALLBACK_RESERVE_MS = 200;
// Stockfish may overshoot `movetime` slightly; leave headroom for bestmove.
const MOVETIME_HEADROOM_MS = 150;
const MIN_MOVETIME_MS = 50;

function timeoutError(message) {
	const err = new Error(message);
	err.code = "ENGINE_TIMEOUT";
	return err;
}

/**
 * Parse a single UCI `info` line containing a score and principal variation
 * into a structured MultiPV candidate entry (Issue #888).
 *
 * @param {string} line
 * @returns {{ rank: number, depth: number|null, cp: number|null, mate: number|null, pv: string[] }|null}
 */
function parseMultiPvInfoLine(line) {
	if (typeof line !== "string" || !line.startsWith("info ")) return null;
	const depthMatch = line.match(/\bdepth\s+(\d+)/);
	const scoreMatch = line.match(/\bscore\s+(cp|mate)\s+(-?\d+)/);
	const pvMatch = line.match(/\bpv\s+(.+)$/);
	if (!scoreMatch || !pvMatch) return null;

	const multiPvMatch = line.match(/\bmultipv\s+(\d+)/);
	const rank = multiPvMatch ? Number(multiPvMatch[1]) : 1;
	const depth = depthMatch ? Number(depthMatch[1]) : null;
	const cp = scoreMatch[1] === "cp" ? Number(scoreMatch[2]) : null;
	const mate = scoreMatch[1] === "mate" ? Number(scoreMatch[2]) : null;
	const pv = pvMatch[1].trim().split(/\s+/).filter(Boolean);
	if (pv.length === 0) return null;

	return { rank, depth, cp, mate, pv };
}

/**
 * Deduplicate and sort parsed UCI MultiPV info lines, keeping the deepest
 * reported line per rank (`1..maxLines`) sorted ascending by rank (Issue #888).
 *
 * @param {Array<string|object>} infoLines
 * @param {number} [maxLines=5]
 * @returns {{ depth: number, lines: Array<{ rank: number, depth: number|null, cp: number|null, mate: number|null, pv: string[] }> }}
 */
function parseMultiPvLines(infoLines = [], maxLines = 5) {
	const byRank = new Map();
	let maxDepth = 0;

	for (const raw of infoLines) {
		const parsed = typeof raw === "string" ? parseMultiPvInfoLine(raw) : raw;
		if (!parsed || !Number.isInteger(parsed.rank) || parsed.rank < 1 || parsed.rank > maxLines) continue;
		const prev = byRank.get(parsed.rank);
		const curDepth = parsed.depth ?? 0;
		const prevDepth = prev && prev.depth !== null ? prev.depth : -1;
		if (!prev || curDepth >= prevDepth) {
			byRank.set(parsed.rank, parsed);
		}
		if (curDepth > maxDepth) maxDepth = curDepth;
	}

	const lines = Array.from(byRank.values()).sort((a, b) => a.rank - b.rank);
	return { depth: maxDepth, lines };
}

/** Standard castling needs FEN rights that the board-only move enumerator does not track. */
function isLegalCastlingMove(task, move) {
	if (!move || move.promotion !== null || !["white", "black"].includes(task.turn)) return false;
	const homeRow = task.turn === "white" ? 7 : 0;
	const king = task.turn === "white" ? "K" : "k";
	const rook = task.turn === "white" ? "R" : "r";
	const destination = move.to[1];
	if (move.from[0] !== homeRow || move.from[1] !== 4 || move.to[0] !== homeRow ||
		![2, 6].includes(destination)) return false;
	const kingSide = destination === 6;
	const rookCol = kingSide ? 7 : 0;
	const right = task.turn === "white" ? (kingSide ? "K" : "Q") : (kingSide ? "k" : "q");
	const rights = typeof task.fen === "string" ? (task.fen.trim().split(/\s+/)[2] || "") : "";
	const board = task.board;
	if (!rights.includes(right) || board[homeRow][4] !== king || board[homeRow][rookCol] !== rook) return false;
	// Queenside b-file must also be clear for the rook, although the king does not cross it.
	const clearCols = kingSide ? [5, 6] : [1, 2, 3];
	if (clearCols.some((col) => board[homeRow][col] !== ".") || chessEngine.isKingInCheck(board, task.turn)) return false;
	const crossedCols = kingSide ? [5, 6] : [3, 2];
	return crossedCols.every((kingCol) => {
		const finalPosition = kingCol === destination;
		const rookTarget = kingSide ? 5 : 3;
		const checkBoard = board.map((rank, row) => rank.map((piece, col) => {
			if (row !== homeRow) return piece;
			if (col === 4 || (finalPosition && col === rookCol)) return ".";
			if (col === kingCol) return king;
			if (finalPosition && col === rookTarget) return rook;
			return piece;
		}));
		return !chessEngine.isKingInCheck(checkBoard, task.turn);
	});
}

/**
 * Minimal line-oriented UCI client around a spawned engine process.
 * Stays alive between searches so each move doesn't pay process start-up
 * and `uci` handshake costs.
 */
class UciEngine {
	constructor(command, args = [], { onPid } = {}) {
		this.command = command;
		this.args = args;
		this.onPid = onPid || (() => {});
		this.process = null;
		this.ready = false;
		this.dead = false;
		this.buffer = "";
		this.waiters = new Set();
		this.lastMultiPv = 1;
	}

	_start() {
		if (this.process) return;

		const child = spawn(this.command, this.args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
		this.process = child;

		child.stdout.on("data", (chunk) => this._onData(chunk));
		child.on("error", (err) => this._fail(err));
		child.on("exit", (code, signal) => {
			this._fail(new Error(`Engine exited (code ${code}, signal ${signal})`));
		});
		// Writing to an engine that just died raises EPIPE on stdin; the exit
		// handler above already reports that failure.
		child.stdin.on("error", () => {});

		if (child.pid) this.onPid(child.pid);
	}

	_onData(chunk) {
		this.buffer += chunk.toString();
		const lines = this.buffer.split(/\r?\n/);
		this.buffer = lines.pop();
		for (const raw of lines) {
			const line = raw.trim();
			if (!line) continue;
			for (const waiter of [...this.waiters]) {
				if (waiter.predicate(line)) {
					this._settle(waiter, null, line);
				}
			}
		}
	}

	_settle(waiter, err, line) {
		if (!this.waiters.delete(waiter)) return;
		clearTimeout(waiter.timer);
		if (err) waiter.reject(err);
		else waiter.resolve(line);
	}

	_fail(err) {
		if (this.dead) return;
		this.dead = true;
		this.ready = false;
		for (const waiter of [...this.waiters]) this._settle(waiter, err);
		this.onPid(null);
	}

	send(command) {
		if (this.dead || !this.process) throw new Error("Engine is not running");
		this.process.stdin.write(`${command}\n`);
	}

	waitFor(predicate, timeoutMs, label) {
		if (this.dead) return Promise.reject(new Error("Engine is not running"));
		return new Promise((resolve, reject) => {
			const waiter = { predicate, resolve, reject, timer: null };
			waiter.timer = setTimeout(
				() => this._settle(waiter, timeoutError(`Engine timed out waiting for ${label}`)),
				Math.max(0, timeoutMs),
			);
			this.waiters.add(waiter);
		});
	}

	async _handshake(deadline) {
		this._start();
		if (this.ready) return;
		const handshake = this.waitFor((line) => line === "uciok", deadline - Date.now(), "uciok");
		this.send("uci");
		await handshake;
		this.ready = true;
	}

	/**
	 * Run one search and resolve to the engine's `bestmove` token
	 * (e.g. "e2e4", or "(none)" when the side to move has no legal moves).
	 */
	async search({ fen, skillLevel, depth, moveTimeMs, deadline }) {
		const { bestMove } = await this._go({ fen, skillLevel, goCommand: `go depth ${depth} movetime ${moveTimeMs}`, deadline });
		return bestMove;
	}

	/**
	 * Run a full-strength fixed-depth search and resolve to the best move and
	 * the last reported score from the side to move's perspective (mate = ±100000).
	 */
	analyze({ fen, depth, deadline }) {
		return this._go({ fen, skillLevel: 20, goCommand: `go depth ${depth}`, deadline });
	}

	/**
	 * Run a full-strength fixed-depth MultiPV search and return sorted candidate lines (Issue #888).
	 */
	analyzeMultiPv({ fen, depth, multiPv = 3, deadline }) {
		return this._go({
			fen,
			skillLevel: 20,
			multiPv,
			goCommand: `go depth ${depth}`,
			deadline,
			collectMultiPv: true,
		});
	}

	async _go({ fen, skillLevel, multiPv = 1, goCommand, deadline, collectMultiPv = false }) {
		await this._handshake(deadline);

		this.send(`setoption name Skill Level value ${skillLevel}`);
		if (collectMultiPv || this.lastMultiPv !== multiPv) {
			this.send(`setoption name MultiPV value ${multiPv}`);
			this.lastMultiPv = multiPv;
		}
		// Every request is an independent position, so drop the previous
		// game's hash/history before searching.
		this.send("ucinewgame");
		const ready = this.waitFor((line) => line === "readyok", deadline - Date.now(), "readyok");
		this.send("isready");
		await ready;

		let scoreCp = null;
		const infoLines = collectMultiPv ? [] : null;
		const bestMove = this.waitFor((line) => {
			if (collectMultiPv && line.startsWith("info ")) {
				infoLines.push(line);
			}
			const score = line.match(/\bscore\s+(cp|mate)\s+(-?\d+)/);
			if (score) {
				scoreCp = score[1] === "mate" ? Math.sign(Number(score[2])) * 100000 : Number(score[2]);
			}
			return line.startsWith("bestmove");
		}, deadline - Date.now(), "bestmove");
		this.send(`position fen ${fen}`);
		this.send(goCommand);
		const line = await bestMove;
		const bestMoveToken = line.split(/\s+/)[1];
		if (collectMultiPv) {
			const parsed = parseMultiPvLines(infoLines, multiPv);
			return {
				bestMove: bestMoveToken === "(none)" ? null : bestMoveToken,
				depth: parsed.depth || null,
				multiPv,
				lines: parsed.lines,
			};
		}
		return { bestMove: bestMoveToken, scoreCp };
	}

	kill() {
		this._fail(new Error("Engine killed"));
		if (this.process) {
			try {
				this.process.stdin.end();
				this.process.kill("SIGKILL");
			} catch (_) { /* already exited */ }
		}
	}
}

/**
 * Build the per-worker move calculator. Exported separately from the
 * thread wiring below so it can be unit tested in-process.
 */
function createMoveHandler({ enginePath, engineArgs = [], onEnginePid } = {}) {
	let engine = null;
	let engineUnavailableUntil = 0;

	function ensureEngine() {
		if (!engine || engine.dead) {
			engine = new UciEngine(enginePath, engineArgs, { onPid: onEnginePid });
		}
		return engine;
	}

	// A hung or broken engine is killed and lazily re-spawned on the next
	// request; a missing binary is not retried for a while.
	function discardEngine(err) {
		if (engine) engine.kill();
		engine = null;
		if (err.code === "ENOENT" || err.code === "EACCES") {
			engineUnavailableUntil = Date.now() + ENGINE_RETRY_COOLDOWN_MS;
		}
	}

	async function askEngine(task, deadline) {
		ensureEngine();

		const budget = deadline - Date.now();
		const moveTimeMs = Math.max(
			MIN_MOVETIME_MS,
			Math.min(task.moveTimeMs, budget - MOVETIME_HEADROOM_MS),
		);

		return engine.search({
			fen: task.fen,
			skillLevel: task.skillLevel,
			depth: task.depth,
			moveTimeMs,
			deadline,
		});
	}

	async function computeMove(task) {
		const startedAt = Date.now();
		const engineDeadline = task.deadline - FALLBACK_RESERVE_MS;
		let fallbackReason = null;

		if (!enginePath) {
			fallbackReason = "no engine configured";
		} else if (Date.now() < engineUnavailableUntil) {
			fallbackReason = "engine unavailable";
		} else {
			try {
				const uci = await askEngine(task, engineDeadline);
				if (uci === "(none)") {
					return { move: null, uci: null, engine: "stockfish", elapsedMs: Date.now() - startedAt };
				}
				const move = parseUciMove(uci);
				const castle = move && move.from[0] === move.to[0] && Math.abs(move.to[1] - move.from[1]) === 2 &&
					task.board[move.from[0]][move.from[1]].toLowerCase() === "k";
				const legal = move && (castle ? isLegalCastlingMove(task, move) : getLegalMoves(task.board, task.turn, task.lastMove || null).some((candidate) =>
					JSON.stringify(candidate.from) === JSON.stringify(move.from) &&
					JSON.stringify(candidate.to) === JSON.stringify(move.to) &&
					(candidate.promotion === move.promotion || candidate.promotion === "q" && /^[qrbn]$/.test(move.promotion))));
				if (legal) {
					return { move, uci, engine: "stockfish", elapsedMs: Date.now() - startedAt };
				}
				fallbackReason = move ? `illegal engine move "${uci}"` : `unparseable engine move "${uci}"`;
			} catch (err) {
				fallbackReason = err.message;
				discardEngine(err);
			}
		}

		const heuristic = pickHeuristicMove(task.board, task.turn, task.lastMove || null, task.skillLevel);
		if (!heuristic) {
			return { move: null, uci: null, engine: "heuristic", fallbackReason, elapsedMs: Date.now() - startedAt };
		}
		return {
			move: heuristic,
			uci: toUciMove(heuristic),
			engine: "heuristic",
			fallbackReason,
			elapsedMs: Date.now() - startedAt,
		};
	}

	/** Full-strength analysis for post-game review. No heuristic fallback: a missing engine is an error. */
	async function analyzePosition(task) {
		if (!enginePath || Date.now() < engineUnavailableUntil) {
			const err = new Error("Stockfish engine is unavailable for analysis");
			err.code = "ENGINE_UNAVAILABLE";
			throw err;
		}
		try {
			return await ensureEngine().analyze({ fen: task.fen, depth: task.depth, deadline: task.deadline - FALLBACK_RESERVE_MS });
		} catch (err) {
			discardEngine(err);
			throw err;
		}
	}

	/** Full-strength MultiPV candidate-line analysis (Issue #888). */
	async function analyzeMultiPv(task) {
		if (!enginePath || Date.now() < engineUnavailableUntil) {
			const err = new Error("Stockfish engine is unavailable for analysis");
			err.code = "ENGINE_UNAVAILABLE";
			throw err;
		}
		try {
			return await ensureEngine().analyzeMultiPv({
				fen: task.fen,
				depth: task.depth,
				multiPv: task.multiPv,
				deadline: task.deadline - FALLBACK_RESERVE_MS,
			});
		} catch (err) {
			discardEngine(err);
			throw err;
		}
	}

	function dispose() {
		if (engine) engine.kill();
		engine = null;
	}

	return { computeMove, analyzePosition, analyzeMultiPv, dispose };
}

if (!isMainThread && parentPort) {
	const handler = createMoveHandler({
		enginePath: workerData && workerData.enginePath,
		engineArgs: (workerData && workerData.engineArgs) || [],
		onEnginePid: (pid) => parentPort.postMessage({ type: "engine-pid", pid }),
	});

	parentPort.on("message", async (message) => {
		if (!message || message.type !== "task") return;
		try {
			const result = message.payload.kind === "analyze-multipv"
				? await handler.analyzeMultiPv(message.payload)
				: message.payload.kind === "analyze"
					? await handler.analyzePosition(message.payload)
					: await handler.computeMove(message.payload);
			parentPort.postMessage({ type: "result", id: message.id, result });
		} catch (err) {
			parentPort.postMessage({ type: "result", id: message.id, error: { message: err.message, code: err.code } });
		}
	});

	parentPort.on("close", () => handler.dispose());
}

module.exports = {
	UciEngine,
	createMoveHandler,
	isLegalCastlingMove,
	parseMultiPvInfoLine,
	parseMultiPvLines,
	ENGINE_RETRY_COOLDOWN_MS,
};
