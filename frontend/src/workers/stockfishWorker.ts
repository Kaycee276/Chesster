/**
 * Stockfish evaluation Web Worker.
 *
 * Runs the UCI protocol handling off the UI thread and hosts the Stockfish
 * WASM engine (lite, single-threaded build vendored in public/stockfish) as a
 * nested worker, so neither parsing nor searching can block React rendering.
 *
 * Protocol: see EngineRequest / EngineResponse in ./engineController.
 */
import {
	EngineController,
	resolveHashCapMb,
	type EngineRequest,
	type EngineResponse,
} from "./engineController";

const ENGINE_URL = `${import.meta.env.BASE_URL}stockfish/stockfish-19-lite-single.js`;

// Typed view of the dedicated worker scope (the app is compiled with DOM libs).
const scope = self as unknown as {
	postMessage(message: EngineResponse): void;
	onmessage: ((event: MessageEvent<EngineRequest>) => void) | null;
};

let activeEngine: Worker | null = null;

/**
 * Spawns the nested Stockfish worker. The controller calls this again to
 * respawn after an idle shutdown or a watchdog restart; output from any engine
 * other than the current one is ignored so a terminated worker cannot leak
 * stale evaluations into the new session.
 */
function spawnEngine(): Worker {
	const engine = new Worker(new URL(ENGINE_URL, self.location.origin));
	activeEngine = engine;

	engine.onmessage = (event: MessageEvent<unknown>) => {
		if (engine === activeEngine && typeof event.data === "string") {
			controller.handleEngineOutput(event.data);
		}
	};

	engine.onerror = (event: ErrorEvent) => {
		event.preventDefault();
		if (engine !== activeEngine) return;
		scope.postMessage({ type: "error", message: event.message || "Stockfish engine failed to load" });
	};

	return engine;
}

const controller = new EngineController(
	spawnEngine(),
	(message) => scope.postMessage(message),
	{ spawnEngine, maxHashMb: resolveHashCapMb() },
);

scope.onmessage = (event) => controller.handleRequest(event.data);

controller.start();
