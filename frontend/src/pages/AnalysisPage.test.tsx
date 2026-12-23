import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
	render,
	screen,
	cleanup,
	fireEvent,
	waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import AnalysisPage from "./AnalysisPage";
import { useToastStore } from "../store/toastStore";
import { useStockfishEvaluation } from "../hooks/useStockfishEvaluation";
import { INITIAL_FEN } from "../utils/variationTree";

vi.mock("../hooks/useStockfishEvaluation", () => ({
	useStockfishEvaluation: vi.fn(() => ({ status: "ready", evaluation: null, variations: [] })),
}));

// The accuracy hook spawns a Stockfish worker; stub it so the page renders
// in jsdom without one.
const accuracyMock = vi.hoisted(() => ({ result: null as unknown }));

vi.mock("../hooks/useMoveAccuracyAnalysis", () => ({
	ANALYSIS_SEARCH_DEPTH: 10,
	useMoveAccuracyAnalysis: (moves: unknown[]) => ({
		progress: "idle",
		evaluated: 0,
		total: 0,
		evaluations: moves.length ? [0, -420, -420, ...moves.slice(2).map(() => -420)] : [],
		result: accuracyMock.result,
	}),
}));

const SINGLE_GAME = `[Event "Test Match"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O 1-0`;

const COLLECTION = `${SINGLE_GAME}

[Event "Second Game"]
[White "Carla"]
[Black "Dave"]
[Result "0-1"]

1. d4 d5 2. c4 e6 0-1`;

/** Renders AnalysisPage with the router context it needs. */
function renderPage() {
	return render(
		<MemoryRouter>
			<AnalysisPage />
		</MemoryRouter>,
	);
}

/** Creates a File and dispatches a drop event carrying it. */
function dropFile(file: File) {
	fireEvent.drop(window, {
		dataTransfer: {
			files: [file],
			types: ["Files"],
		},
	});
}

function makePgnFile(content: string, name = "games.pgn") {
	return new File([content], name, { type: "text/plain" });
}

beforeEach(() => {
	accuracyMock.result = null;
	vi.mocked(useStockfishEvaluation).mockClear();
	useToastStore.setState({ toasts: [] });
});

afterEach(() => {
	cleanup();
});

describe("AnalysisPage board editor (#757)", () => {
	it("loads a validated custom position into the analysis board", async () => {
		renderPage();

		fireEvent.click(screen.getByRole("button", { name: /board editor/i }));
		expect(screen.getByRole("dialog", { name: "Board Editor" })).toBeInTheDocument();

		fireEvent.click(screen.getByText("Apply Position"));

		await waitFor(() => {
			expect(screen.queryByRole("dialog", { name: "Board Editor" })).not.toBeInTheDocument();
		});
		expect(
			useToastStore.getState().toasts.some((toast) => toast.message === "Custom position loaded"),
		).toBe(true);
	});
});

describe("AnalysisPage PGN drag-and-drop (#318)", () => {
	it("seeks a graph blunder to its board position and requests candidate analysis", async () => {
		renderPage();
		dropFile(makePgnFile(SINGLE_GAME));
		await screen.findByText(/Alice vs Bob · 1-0/, {}, { timeout: 5000 });
		const blunder = screen.getByRole("button", { name: "1. e4?? · Blunder (-4.20 pawns)" });
		fireEvent.click(blunder);
		await waitFor(() => {
			const [fen, options] = vi.mocked(useStockfishEvaluation).mock.calls.at(-1)!;
			expect(fen?.split(" ").slice(0, 2).join(" ")).toBe("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b");
			expect(options).toMatchObject({ enabled: true });
		});
		expect(blunder).toHaveAttribute("aria-pressed", "true");
	});

	it("loads a dropped single-game PGN instantly", async () => {
		renderPage();

		dropFile(makePgnFile(SINGLE_GAME));

		// Moves land in the analysis tree.
		await waitFor(() =>
			expect(screen.getByText("e4")).toBeInTheDocument(),
		);
		// Header info is shown.
		await waitFor(() =>
			expect(screen.getByText(/Alice vs Bob/)).toBeInTheDocument(),
		);
		// Success toast confirms the import.
		expect(
			useToastStore.getState().toasts.some((t) => t.type === "success"),
		).toBe(true);
		// No selector is shown for single-game files.
		expect(
			screen.queryByLabelText(/select game from pgn file/i),
		).not.toBeInTheDocument();
	});

	it("shows the game selector for a multi-game collection and switches games", async () => {
		renderPage();

		dropFile(makePgnFile(COLLECTION));

		const selector = await screen.findByLabelText(
			/select game from pgn file/i,
		);
		// The first game is loaded right away. Match the header span (which
		// includes the result) rather than the selector option labels.
		expect(screen.getByText(/Alice vs Bob · 1-0/)).toBeInTheDocument();

		// Switch to the second game via the dropdown.
		fireEvent.change(selector, { target: { value: "1" } });
		await waitFor(() =>
			expect(screen.getByText(/Carla vs Dave · 0-1/)).toBeInTheDocument(),
		);
	});

	it("shows an error toast for a corrupt PGN file", async () => {
		renderPage();

		dropFile(makePgnFile("1. e4 e5 2. Bc4 3. nonsense", "broken.pgn"));

		await waitFor(() =>
			expect(
				useToastStore.getState().toasts.some((t) => t.type === "error"),
			).toBe(true),
		);
	});

	it("shows an error toast for an unreadable file", async () => {
		renderPage();

		const file = makePgnFile(SINGLE_GAME);
		// Simulate a FileReader failure.
		vi.spyOn(FileReader.prototype, "readAsText").mockImplementation(
			function (this: FileReader) {
				// Dispatching the DOM error event invokes the onerror handler.
				this.dispatchEvent(new Event("error"));
			},
		);

		dropFile(file);

		await waitFor(() =>
			expect(
				useToastStore
					.getState()
					.toasts.some((t) => /could not read/i.test(t.message)),
			).toBe(true),
		);
		vi.restoreAllMocks();
	});

	it("renders flip board button and toggles board orientation (#695)", async () => {
		renderPage();
		const flipBtn = screen.getByRole("button", { name: /flip board orientation/i });
		expect(flipBtn).toBeInTheDocument();
		fireEvent.click(flipBtn);
	});

	it("renders CAPS accuracy circular gauges when game is loaded (#683)", async () => {
		renderPage();
		dropFile(makePgnFile(SINGLE_GAME));
		await screen.findByText(/Alice vs Bob · 1-0/, {}, { timeout: 5000 });

		await waitFor(() => {
			expect(screen.getByTestId("caps-gauge-white")).toBeInTheDocument();
			expect(screen.getByTestId("caps-gauge-black")).toBeInTheDocument();
			expect(screen.getByText(/White CAPS/i)).toBeInTheDocument();
			expect(screen.getByText(/Black CAPS/i)).toBeInTheDocument();
		});
	});

	it("opens engine settings popover, adjusts depth, threads, and hash size, and persists to localStorage (#795)", async () => {
		renderPage();

		const settingsBtn = screen.getByRole("button", { name: /engine settings/i });
		expect(settingsBtn).toBeInTheDocument();
		fireEvent.click(settingsBtn);

		// Popover appears
		expect(screen.getByTestId("engine-settings-popover")).toBeInTheDocument();
		expect(screen.getByText(/Engine Performance Settings/i)).toBeInTheDocument();

		// Check thread selection buttons
		const thread2Btn = screen.getByRole("button", { name: "2 threads" });
		expect(thread2Btn).toBeInTheDocument();
		fireEvent.click(thread2Btn);

		// Check hash size selection
		const hash64Btn = screen.getByRole("button", { name: "64 megabytes hash table" });
		expect(hash64Btn).toBeInTheDocument();
		fireEvent.click(hash64Btn);

		// Check depth increase/decrease buttons
		const incDepthBtn = screen.getByRole("button", { name: "Increase depth" });
		fireEvent.click(incDepthBtn);

		// Verify preferences are persisted in localStorage
		const raw = localStorage.getItem("chesster_analysis_preferences");
		expect(raw).toBeTruthy();
		const saved = JSON.parse(raw!);
		expect(saved.threads).toBe(2);
		expect(saved.hashSizeMb).toBe(64);
		expect(saved.targetDepth).toBeGreaterThanOrEqual(18);
	});
});

describe("AnalysisPage variation tree (#847)", () => {
	async function loadSingleGame() {
		renderPage();
		fireEvent.click(screen.getByRole("button", { name: /paste pgn/i }));
		fireEvent.change(screen.getByPlaceholderText(/1\. e4 e5/), {
			target: { value: SINGLE_GAME },
		});
		fireEvent.click(screen.getByRole("button", { name: /^import$/i }));
		await screen.findByText(/Alice vs Bob · 1-0/);
	}

	function moveButton(label: string) {
		return screen.getByRole("button", { name: `View move ${label}` });
	}

	function moveNode(label: string) {
		return moveButton(label).closest("[data-mainline]") as HTMLElement;
	}

	function latestEngineFen() {
		return vi.mocked(useStockfishEvaluation).mock.calls.at(-1)?.[0] ?? "";
	}

	it("creates a selectable variation from a historical node without changing the main line", async () => {
		await loadSingleGame();

		fireEvent.click(moveButton("1. e4"));
		fireEvent.click(screen.getByTestId("analysis-square-c7"));
		fireEvent.click(screen.getByTestId("analysis-square-c5"));

		const variation = await screen.findByRole("button", { name: "View move 1... c5" });
		expect(moveNode("1... c5")).toHaveAttribute("data-mainline", "false");

		await waitFor(() =>
			expect(latestEngineFen().split(" ").slice(0, 2).join(" ")).toBe(
				"rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w",
			),
		);

		// The original main line remains intact beside the new branch.
		expect(moveButton("1... e5")).toBeInTheDocument();
		expect(moveButton("5. O-O")).toBeInTheDocument();

		// Selecting an earlier mainline node updates the engine request again.
		fireEvent.click(moveButton("1. e4"));
		await waitFor(() =>
			expect(latestEngineFen().split(" ").slice(0, 2).join(" ")).toBe(
				"rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b",
			),
		);

		fireEvent.click(variation);
		await waitFor(() =>
			expect(latestEngineFen().split(" ").slice(0, 2).join(" ")).toBe(
				"rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w",
			),
		);

		// Variations can be collapsed and expanded without affecting selection.
		fireEvent.click(screen.getByRole("button", { name: "Collapse variation starting c5" }));
		expect(
			screen.queryByRole("button", { name: "View move 1... c5" }),
		).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Expand variation starting c5" }));
		expect(moveButton("1... c5")).toBeInTheDocument();
	}, 15000);

	it("navigates with arrow keys and cycles sibling variations", async () => {
		await loadSingleGame();

		fireEvent.click(moveButton("1. e4"));
		fireEvent.click(screen.getByTestId("analysis-square-c7"));
		fireEvent.click(screen.getByTestId("analysis-square-c5"));
		await screen.findByRole("button", { name: "View move 1... c5" });

		const activeLabel = () =>
			document.querySelector('[aria-current="true"]')?.getAttribute("aria-label");

		await waitFor(() => expect(activeLabel()).toBe("View move 1... c5"));

		fireEvent.keyDown(window, { key: "ArrowLeft" });
		await waitFor(() => expect(activeLabel()).toBe("View move 1. e4"));

		fireEvent.keyDown(window, { key: "ArrowRight" });
		await waitFor(() => expect(activeLabel()).toBe("View move 1... e5"));

		fireEvent.keyDown(window, { key: "ArrowDown" });
		await waitFor(() => expect(activeLabel()).toBe("View move 1... c5"));
		expect(latestEngineFen()).toContain("2p5/4P3");

		fireEvent.keyDown(window, { key: "ArrowUp" });
		await waitFor(() => expect(activeLabel()).toBe("View move 1... e5"));

		fireEvent.keyDown(window, { key: "End" });
		await waitFor(() => expect(activeLabel()).toBe("View move 5. O-O"));

		fireEvent.keyDown(window, { key: "Home" });
		await waitFor(() => expect(latestEngineFen()).toBe(INITIAL_FEN));
	}, 15000);

	it("promotes a variation to the main line and exports full tree PGN", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", {
			value: { writeText },
			configurable: true,
		});

		await loadSingleGame();

		fireEvent.click(moveButton("1. e4"));
		fireEvent.click(screen.getByTestId("analysis-square-c7"));
		fireEvent.click(screen.getByTestId("analysis-square-c5"));
		await screen.findByRole("button", { name: "View move 1... c5" });

		fireEvent.click(screen.getByRole("button", { name: "Move actions for c5" }));
		fireEvent.click(screen.getByRole("menuitem", { name: /promote to mainline/i }));

		await waitFor(() => {
			expect(moveNode("1... c5")).toHaveAttribute("data-mainline", "true");
			expect(moveNode("1... e5")).toHaveAttribute("data-mainline", "false");
		});

		fireEvent.click(screen.getByRole("button", { name: /copy pgn to clipboard/i }));
		await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));

		const exported = writeText.mock.calls[0][0] as string;
		expect(exported).toContain("1. e4 c5");
		expect(exported).toContain(
			"(1... e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O)",
		);
		expect(exported).toContain("1-0");
	}, 15000);

	it("deletes only variation branches and persists comments in exported PGN", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", {
			value: { writeText },
			configurable: true,
		});

		await loadSingleGame();

		fireEvent.click(moveButton("1. e4"));
		fireEvent.click(screen.getByTestId("analysis-square-c7"));
		fireEvent.click(screen.getByTestId("analysis-square-c5"));
		await screen.findByRole("button", { name: "View move 1... c5" });

		// Mainline moves cannot be deleted as variations.
		fireEvent.click(screen.getByRole("button", { name: "Move actions for e5" }));
		const deleteMainline = screen.getByRole("menuitem", { name: /delete variation/i });
		expect(deleteMainline).toBeDisabled();
		fireEvent.click(deleteMainline);
		expect(moveButton("1... e5")).toBeInTheDocument();

		// Right-clicking the active variation removes only that branch.
		fireEvent.contextMenu(moveButton("1... c5"));
		fireEvent.click(screen.getByRole("menuitem", { name: /delete variation/i }));
		await waitFor(() =>
			expect(
				screen.queryByRole("button", { name: "View move 1... c5" }),
			).not.toBeInTheDocument(),
		);
		expect(moveButton("1... e5")).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: "Move actions for e4" }));
		fireEvent.click(screen.getByRole("menuitem", { name: /add comment/i }));
		const input = screen.getByRole("textbox", { name: "Comment for move e4" });
		fireEvent.change(input, { target: { value: "King pawn opening" } });
		fireEvent.click(screen.getByRole("button", { name: /^save$/i }));

		expect(await screen.findByText("King pawn opening")).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: /copy pgn to clipboard/i }));
		await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
		expect(writeText.mock.calls[0][0]).toContain("{King pawn opening}");
	}, 15000);
});


describe("AnalysisPage accuracy summary and opening badge (#897)", () => {
	const summary = (accuracy: number, counts: Record<string, number>) => ({
		accuracy,
		meanCpl: 20,
		total: 9,
		counts: { brilliant: 0, best: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0, ...counts },
	});

	/** 9 plies: white moves at even indexes. Ply 3 is a black blunder, ply 6 a white mistake. */
	function seedAccuracy() {
		const q = ["best", "good", "best", "blunder", "good", "good", "mistake", "good", "best"];
		accuracyMock.result = {
			moves: q.map((quality) => ({ quality, cpl: 0 })),
			white: summary(88.4, { best: 3, good: 1, mistake: 1 }),
			black: summary(61.2, { good: 3, blunder: 1 }),
		};
	}

	const currentPly = () => Number((screen.getByLabelText("Move scrubber") as HTMLInputElement).value);

	async function loadGame() {
		renderPage();
		dropFile(makePgnFile(SINGLE_GAME));
		await waitFor(() => expect(screen.getByLabelText("Accuracy summary")).toBeTruthy());
	}

	it("shows per-side accuracy percentages and classification counts", async () => {
		seedAccuracy();
		await loadGame();

		expect(screen.getByTestId("white-accuracy").textContent).toBe("88.4%");
		expect(screen.getByTestId("black-accuracy").textContent).toBe("61.2%");
		expect(screen.getByTestId("white-best-count").textContent).toBe("3");
		expect(screen.getByTestId("black-blunder-count").textContent).toBe("1");
		expect(screen.getByTestId("white-blunder-count").textContent).toBe("0");
	});

	it("derives the ECO opening badge from the mainline", async () => {
		seedAccuracy();
		await loadGame();

		const badge = screen.getByTestId("opening-badge");
		expect(badge.textContent).toContain("C78");
		expect(badge.textContent).toContain("Ruy Lopez");
	});

	it("jumps to the next blunder or mistake and wraps around", async () => {
		seedAccuracy();
		await loadGame();

		const jump = screen.getByRole("button", { name: /next blunder \/ mistake/i });
		fireEvent.click(jump); // from start -> ply 3 (black blunder)
		await waitFor(() => expect(currentPly()).toBe(3));
		fireEvent.click(jump); // -> ply 6 (white mistake)
		await waitFor(() => expect(currentPly()).toBe(6));
		fireEvent.click(jump); // wraps back to ply 3
		await waitFor(() => expect(currentPly()).toBe(3));
	});

	it("seeks to a side's blunder when its count is clicked", async () => {
		seedAccuracy();
		await loadGame();

		fireEvent.click(screen.getByTestId("black-blunder-count"));
		await waitFor(() => expect(currentPly()).toBe(3));
	});
});
