// Minimal UCI engine used by the bot worker tests in place of a real
// Stockfish binary. Usage: node fakeUciEngine.js <mode> [commandLogFile]
//   mode "ok"   -> answers every `go` with `bestmove e2e4`
//   mode "none" -> answers every `go` with `bestmove (none)` (no legal moves)
//   mode "hang" -> never answers `go` (simulates a stuck search)
//   mode "invalid" -> emits malformed UCI output to exercise recovery
//   mode "illegal" -> emits valid-looking coordinates for an illegal move
//   mode "promotion" -> chooses a legal knight underpromotion
//   mode "castle" -> chooses white kingside castling
//   mode "multipv" -> honors `setoption name MultiPV value N` and emits N ranked lines
const fs = require("fs");
const readline = require("readline");

const [mode = "ok", logFile] = process.argv.slice(2);
const out = (line) => process.stdout.write(`${line}\n`);
let multiPv = 1;

const MULTIPV_CANDIDATES = [
	{ rank: 1, score: "cp 34", pv: "e2e4 e7e5 g1f3" },
	{ rank: 2, score: "cp 21", pv: "d2d4 d7d5 c2c4" },
	{ rank: 3, score: "cp 12", pv: "c2c4 e7e5 b1c3" },
	{ rank: 4, score: "mate 4", pv: "g1f3 d7d5 d2d4" },
	{ rank: 5, score: "cp -5", pv: "b1c3 d7d5 d2d4" },
];

readline.createInterface({ input: process.stdin }).on("line", (line) => {
	if (logFile) fs.appendFileSync(logFile, `${line}\n`);

	const multiPvMatch = line.match(/^setoption\s+name\s+MultiPV\s+value\s+(\d+)/i);
	if (multiPvMatch) {
		multiPv = Math.max(1, Number(multiPvMatch[1]));
		return;
	}

	if (line === "uci") {
		out("id name FakeFish");
		out("uciok");
	} else if (line === "isready") {
		out("readyok");
	} else if (line.startsWith("go")) {
		if (mode === "hang") return;
		if (mode === "multipv") {
			const depthMatch = line.match(/\bdepth\s+(\d+)/);
			const requestedDepth = depthMatch ? Number(depthMatch[1]) : 12;
			const count = Math.max(1, Math.min(multiPv, MULTIPV_CANDIDATES.length));
			for (let i = 0; i < count; i++) {
				out(`info depth 1 multipv ${MULTIPV_CANDIDATES[i].rank} score cp 5 pv ${MULTIPV_CANDIDATES[i].pv}`);
			}
			for (let i = count - 1; i >= 0; i--) {
				const c = MULTIPV_CANDIDATES[i];
				out(`info depth ${requestedDepth} seldepth ${requestedDepth + 2} multipv ${c.rank} score ${c.score} nodes 4096 pv ${c.pv}`);
			}
			out("bestmove e2e4 ponder e7e5");
			return;
		}
		out("info depth 1 score cp 20 pv e2e4");
		out(mode === "none" ? "bestmove (none)" : mode === "invalid" ? "bestmove zz99" : mode === "illegal" ? "bestmove a1a1" : mode === "promotion" ? "bestmove a7a8n" : mode === "castle" ? "bestmove e1g1" : "bestmove e2e4 ponder e7e5");
	} else if (line === "quit") {
		process.exit(0);
	}
});
