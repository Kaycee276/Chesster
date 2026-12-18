import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import PuzzlePage from "./PuzzlePage";
import { puzzleApi, type Puzzle } from "../api/puzzleApi";
import { useGameStore } from "../store/gameStore";
import { useThemeStore } from "../store/themeStore";
import { soundService } from "../services/soundService";
vi.mock("../api/puzzleApi", () => ({ puzzleApi: { fetchAdaptivePuzzle: vi.fn() } }));
const puzzle: Puzzle = {
  id: "one",
  fen: "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3",
  sideToMove: "white",
  rating: 1500,
  themes: [],
  solution: [{ from: [7, 5], to: [4, 2] }],
};
async function mount() {
  render(
    <MemoryRouter>
      <PuzzlePage />
    </MemoryRouter>
  );
  await screen.findByText("Adaptive Tactics");
}
function move(to: [number, number] = [4, 2]) {
  fireEvent.click(screen.getByTestId("puzzle-square-7-5"));
  fireEvent.click(screen.getByTestId(`puzzle-square-${to[0]}-${to[1]}`));
}
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useGameStore.setState({
    puzzleRating: 1500,
    puzzleRD: 350,
    puzzleVolatility: 0.06,
    ratedPuzzleIds: [],
  });
  useThemeStore.setState({ boardTheme: "classic", pieceSet: "standard" });
  vi.mocked(puzzleApi.fetchAdaptivePuzzle).mockResolvedValue(puzzle);
  vi.spyOn(soundService, "brilliant").mockImplementation(() => {});
  vi.spyOn(soundService, "playAlert").mockImplementation(() => {});
});
describe("adaptive puzzle training", () => {
  it("requests the persisted rating and uses the new rating for the next puzzle", async () => {
    useGameStore.setState({ puzzleRating: 1600 });
    await mount();
    expect(puzzleApi.fetchAdaptivePuzzle).toHaveBeenCalledWith(
      1600,
      undefined,
      expect.any(AbortSignal)
    );
    move();
    expect(useGameStore.getState().puzzleRating).toBeGreaterThan(1600);
    expect(screen.getByText(/\+\d+ Rating/)).toBeInTheDocument();
    expect(soundService.brilliant).toHaveBeenCalledOnce();
    const rating = useGameStore.getState().puzzleRating;
    vi.mocked(puzzleApi.fetchAdaptivePuzzle).mockResolvedValue({ ...puzzle, id: "two" });
    fireEvent.click(screen.getByRole("button", { name: "Next puzzle" }));
    await waitFor(() =>
      expect(puzzleApi.fetchAdaptivePuzzle).toHaveBeenLastCalledWith(
        rating,
        "one",
        expect.any(AbortSignal)
      )
    );
    await screen.findByText("Adaptive Tactics");
    expect(screen.queryByText(/\+\d+ Rating/)).not.toBeInTheDocument();
  });
  it("penalizes hints once and never rewards solving or resetting the assisted puzzle", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Hint" }));
    const rating = useGameStore.getState().puzzleRating;
    expect(rating).toBeLessThan(1500);
    expect(screen.getByText(/-\d+ Rating/)).toBeInTheDocument();
    move();
    expect(useGameStore.getState().puzzleRating).toBe(rating);
    fireEvent.click(screen.getByTitle("Reset puzzle to starting position"));
    move();
    expect(useGameStore.getState().puzzleRating).toBe(rating);
    expect(soundService.playAlert).toHaveBeenCalledOnce();
    expect(soundService.brilliant).not.toHaveBeenCalled();
  });
  it("records a wrong move once and cancels the retry timer on reset", async () => {
    await mount();
    move([5, 4]);
    const rating = useGameStore.getState().puzzleRating;
    expect(rating).toBeLessThan(1500);
    fireEvent.click(screen.getByTitle("Reset puzzle to starting position"));
    move();
    expect(useGameStore.getState().puzzleRating).toBe(rating);
  });
  it("blocks extra moves while the opponent reply is pending", async () => {
    vi.mocked(puzzleApi.fetchAdaptivePuzzle).mockResolvedValue({
      ...puzzle,
      solution: [puzzle.solution[0], { from: [0, 6], to: [2, 5] }, { from: [7, 4], to: [7, 5] }],
    });
    await mount();
    move();
    move([5, 4]);
    expect(useGameStore.getState().puzzleRating).toBe(1500);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(screen.getByText("2 / 3 moves")).toBeInTheDocument();
  });
  it("shows fetch errors and allows retrying without changing ratings", async () => {
    vi.mocked(puzzleApi.fetchAdaptivePuzzle).mockRejectedValueOnce(
      new Error("No puzzles in range")
    );
    render(
      <MemoryRouter>
        <PuzzlePage />
      </MemoryRouter>
    );
    await screen.findByText("No puzzles in range");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("Adaptive Tactics");
    expect(useGameStore.getState().puzzleRating).toBe(1500);
  });

  it("orients black-to-move puzzles from black's perspective and maps canonical clicks", async () => {
    vi.mocked(puzzleApi.fetchAdaptivePuzzle).mockResolvedValue({
      ...puzzle,
      id: "black-to-move",
      fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1",
      sideToMove: "black",
      solution: [{ from: [1, 4], to: [3, 4] }],
    });
    await mount();

    const board = screen.getByTestId("puzzle-board");
    expect(board).toHaveAttribute("data-orientation", "black");
    expect(board.firstElementChild).toHaveAttribute("data-testid", "puzzle-square-7-7");
    expect(screen.getByTestId("puzzle-square-1-4")).toHaveAttribute("data-display-row", "6");
    expect(screen.getByTestId("puzzle-square-1-4")).toHaveAttribute("data-display-col", "3");

    fireEvent.click(screen.getByTestId("puzzle-square-1-4"));
    fireEvent.click(screen.getByTestId("puzzle-square-3-4"));
    await waitFor(() => expect(screen.getByText("✓ Puzzle solved!")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Flip board orientation" }));
    expect(board).toHaveAttribute("data-orientation", "white");
  });

  it("renders themed SVG pieces and falls back to the Unicode glyph on asset failure", async () => {
    useThemeStore.setState({ boardTheme: "wood", pieceSet: "wood" });
    await mount();

    const square = screen.getByTestId("puzzle-square-0-0");
    expect(square).toHaveStyle({ backgroundColor: "#f1d7a8" });
    const piece = screen.getByTestId("puzzle-piece-7-5");
    expect(piece.tagName).toBe("IMG");
    expect(piece).toHaveAttribute("data-piece-set", "wood");
    expect(piece.getAttribute("src")).toContain("data:image/svg+xml");

    fireEvent.error(piece);
    await waitFor(() => expect(screen.getByTestId("puzzle-piece-7-5").tagName).toBe("SPAN"));
    expect(screen.getByTestId("puzzle-piece-7-5")).toHaveTextContent("♗");
  });

  it("supports pointer drag and drop while preserving canonical square mapping", async () => {
    await mount();
    const board = screen.getByTestId("puzzle-board");
    vi.spyOn(board, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 800,
      bottom: 800,
      width: 800,
      height: 800,
      toJSON: () => ({}),
    } as DOMRect);

    fireEvent.pointerDown(screen.getByTestId("puzzle-square-7-5"), {
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      clientX: 550,
      clientY: 750,
    });
    fireEvent.pointerMove(board, {
      pointerId: 1,
      pointerType: "mouse",
      clientX: 250,
      clientY: 450,
    });
    expect(screen.getByTestId("puzzle-drag-ghost")).toBeInTheDocument();
    fireEvent.pointerUp(board, {
      pointerId: 1,
      pointerType: "mouse",
      clientX: 250,
      clientY: 450,
    });

    await waitFor(() => expect(screen.getByText("✓ Puzzle solved!")).toBeInTheDocument());
  });

  it("prompts for promotion and accepts an underpromotion to knight", async () => {
    vi.mocked(puzzleApi.fetchAdaptivePuzzle).mockResolvedValue({
      ...puzzle,
      id: "underpromotion",
      fen: "8/4P3/8/8/8/8/8/4k2K w - - 0 1",
      sideToMove: "white",
      solution: [{ from: [1, 4], to: [0, 4], promotion: "n" }],
    });
    await mount();

    fireEvent.click(screen.getByTestId("puzzle-square-1-4"));
    fireEvent.click(screen.getByTestId("puzzle-square-0-4"));
    expect(screen.getByRole("dialog", { name: "Choose promotion piece" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "white knight" }));
    await waitFor(() => expect(screen.getByText("✓ Puzzle solved!")).toBeInTheDocument());
    expect(screen.getByTestId("puzzle-piece-0-4")).toHaveAttribute("data-piece", "N");
  });
});

describe("Puzzle Rush mode", () => {
  beforeEach(() => {
    vi.mocked(puzzleApi.fetchAdaptivePuzzle).mockImplementation(async (targetRating) => ({
      ...puzzle,
      id: `rush-${targetRating}`,
      rating: targetRating,
    }));
  });

  it("starts a blitz run, tracks strikes, and advances through prefetched puzzles", async () => {
    await mount();
    expect(screen.getByRole("button", { name: "Daily" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Puzzle Rush" }));

    expect(screen.getByRole("heading", { name: "Puzzle Rush" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "3-Minute Blitz" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "Start 3-Minute Blitz" }));

    await screen.findByTestId("puzzle-board");
    expect(screen.getByTestId("rush-timer")).toHaveTextContent("03:00");
    expect(screen.getByRole("img", { name: "Strikes: 0 of 3" })).toBeInTheDocument();
    await waitFor(() =>
      expect(puzzleApi.fetchAdaptivePuzzle).toHaveBeenCalledWith(
        1025,
        "rush-950",
        expect.any(AbortSignal),
      ),
    );

    move();

    await waitFor(() => expect(screen.getByTestId("rush-score")).toHaveTextContent("1"));
    expect(screen.getByTestId("rush-puzzle-rating")).toHaveTextContent("875");
    expect(soundService.brilliant).toHaveBeenCalled();
  });

  it("ends after three wrong moves and links every missed puzzle to analysis", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Puzzle Rush" }));
    fireEvent.click(screen.getByRole("button", { name: "Start 3-Minute Blitz" }));
    await screen.findByTestId("puzzle-board");
    await waitFor(() =>
      expect(puzzleApi.fetchAdaptivePuzzle).toHaveBeenCalledWith(
        1025,
        "rush-950",
        expect.any(AbortSignal),
      ),
    );

    const wrongMove = () => {
      fireEvent.click(screen.getByTestId("puzzle-square-7-5"));
      fireEvent.click(screen.getByTestId("puzzle-square-5-4"));
    };

    wrongMove();
    await waitFor(() => expect(screen.getByTestId("rush-puzzle-rating")).toHaveTextContent("875"));
    wrongMove();
    await waitFor(() => expect(screen.getByTestId("rush-puzzle-rating")).toHaveTextContent("950"));
    wrongMove();

    expect(await screen.findByRole("dialog", { name: "Puzzle Rush results" })).toBeInTheDocument();
    expect(screen.getByTestId("rush-summary-score")).toHaveTextContent("0");
    expect(soundService.playAlert).toHaveBeenCalledTimes(3);

    const reviewLinks = screen.getAllByRole("link", { name: "Review in Analysis" });
    expect(reviewLinks).toHaveLength(3);
    for (const link of reviewLinks) {
      expect(link.getAttribute("href")).toMatch(/^\/analysis\?fen=/);
    }
  });
});
