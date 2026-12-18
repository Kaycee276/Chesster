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
