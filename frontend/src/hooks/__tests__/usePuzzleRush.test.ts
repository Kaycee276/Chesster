import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { puzzleApi, type Puzzle } from "../../api/puzzleApi";

const ticker = vi.hoisted(() => ({
  onTick: null as (() => void) | null,
  start: vi.fn(),
  stop: vi.fn(),
}));

vi.mock("../../services/countdownTicker", () => ({
  startCountdownTicker: ticker.start,
}));

vi.mock("../../api/puzzleApi", () => ({
  puzzleApi: { fetchAdaptivePuzzle: vi.fn() },
}));

import {
  PUZZLE_RUSH_BLITZ_MS,
  PUZZLE_RUSH_STORAGE_KEY,
  usePuzzleRush,
} from "../usePuzzleRush";

function makePuzzle(index: number, rating: number): Puzzle {
  return {
    id: `puzzle-${index}`,
    fen: "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3",
    sideToMove: "white",
    rating,
    themes: ["fork"],
    solution: [{ from: [7, 5], to: [4, 2] }],
  };
}

describe("usePuzzleRush", () => {
  let now: number;
  let fetchIndex: number;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    now = 1_000_000;
    fetchIndex = 0;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    ticker.onTick = null;
    ticker.start.mockImplementation((onTick: () => void) => {
      ticker.onTick = onTick;
      return ticker.stop;
    });
    vi.mocked(puzzleApi.fetchAdaptivePuzzle).mockImplementation(async (targetRating) => {
      const puzzle = makePuzzle(fetchIndex, targetRating);
      fetchIndex += 1;
      return puzzle;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("starts at 800 and prefetches at least three upcoming escalating puzzles", async () => {
    const { result } = renderHook(() => usePuzzleRush());

    act(() => result.current.start("blitz_3m"));

    await waitFor(() => expect(result.current.queuedCount).toBe(3));
    expect(result.current.status).toBe("running");
    expect(result.current.currentPuzzle?.rating).toBe(800);
    expect(result.current.remainingMs).toBe(PUZZLE_RUSH_BLITZ_MS);
    expect(puzzleApi.fetchAdaptivePuzzle).toHaveBeenNthCalledWith(
      1,
      800,
      undefined,
      expect.any(AbortSignal),
    );
    expect(puzzleApi.fetchAdaptivePuzzle).toHaveBeenNthCalledWith(
      2,
      875,
      "puzzle-0",
      expect.any(AbortSignal),
    );
    expect(puzzleApi.fetchAdaptivePuzzle).toHaveBeenNthCalledWith(
      4,
      1025,
      "puzzle-2",
      expect.any(AbortSignal),
    );
  });

  it("advances instantly from the queue and ramps the next prefetched rating by 75", async () => {
    const { result } = renderHook(() => usePuzzleRush());
    act(() => result.current.start("blitz_3m"));
    await waitFor(() => expect(result.current.queuedCount).toBe(3));

    act(() => result.current.solveCurrentPuzzle());

    expect(result.current.score).toBe(1);
    expect(result.current.currentPuzzle?.rating).toBe(875);
    expect(result.current.history[0]).toMatchObject({ puzzleId: "puzzle-0", solved: true });
    await waitFor(() =>
      expect(puzzleApi.fetchAdaptivePuzzle).toHaveBeenLastCalledWith(
        1100,
        "puzzle-3",
        expect.any(AbortSignal),
      ),
    );
    await waitFor(() => expect(result.current.queuedCount).toBe(3));
  });

  it("ends the run immediately on the third incorrect move", async () => {
    const { result } = renderHook(() => usePuzzleRush());
    act(() => result.current.start("blitz_3m"));
    await waitFor(() => expect(result.current.queuedCount).toBe(3));

    act(() => result.current.recordIncorrectMove());
    expect(result.current.strikes).toBe(1);
    expect(result.current.status).toBe("running");

    act(() => result.current.recordIncorrectMove());
    expect(result.current.strikes).toBe(2);
    expect(result.current.status).toBe("running");

    act(() => result.current.recordIncorrectMove());
    expect(result.current.strikes).toBe(3);
    expect(result.current.status).toBe("finished");
    expect(result.current.finishReason).toBe("three_strikes");
    expect(result.current.history).toHaveLength(3);
    expect(result.current.history.every((entry) => !entry.solved)).toBe(true);
  });

  it("uses drift-free elapsed time and finishes cleanly at 00:00", async () => {
    const { result } = renderHook(() => usePuzzleRush());
    act(() => result.current.start("blitz_3m"));
    await waitFor(() => expect(result.current.currentPuzzle?.id).toBe("puzzle-0"));

    now += 179_250;
    act(() => ticker.onTick?.());
    expect(result.current.remainingMs).toBe(750);
    expect(result.current.status).toBe("running");

    now += 750;
    act(() => ticker.onTick?.());
    expect(result.current.remainingMs).toBe(0);
    expect(result.current.status).toBe("finished");
    expect(result.current.finishReason).toBe("time_expired");
    expect(ticker.stop).toHaveBeenCalled();
    expect(result.current.history.at(-1)).toMatchObject({
      puzzleId: "puzzle-0",
      solved: false,
    });
  });

  it("does not start a countdown for survival mode", async () => {
    const { result } = renderHook(() => usePuzzleRush());
    act(() => result.current.start("survival"));

    await waitFor(() => expect(result.current.currentPuzzle?.rating).toBe(800));
    expect(result.current.remainingMs).toBeNull();
    expect(ticker.start).not.toHaveBeenCalled();
  });

  it("persists personal bests per variant and restores them after remounting", async () => {
    const first = renderHook(() => usePuzzleRush());
    act(() => first.result.current.start("blitz_3m"));
    await waitFor(() => expect(first.result.current.queuedCount).toBe(3));

    act(() => first.result.current.solveCurrentPuzzle());
    act(() => first.result.current.solveCurrentPuzzle());
    act(() => first.result.current.finishRun());

    expect(first.result.current.score).toBe(2);
    expect(first.result.current.personalBest).toBe(2);
    expect(JSON.parse(localStorage.getItem(PUZZLE_RUSH_STORAGE_KEY) ?? "{}")).toEqual({
      blitz_3m: 2,
      survival: 0,
    });

    first.unmount();
    const second = renderHook(() => usePuzzleRush());
    expect(second.result.current.personalBest).toBe(2);
    expect(second.result.current.highScores).toEqual({ blitz_3m: 2, survival: 0 });
  });

  it("resets score, strikes, history, and the countdown cleanly", async () => {
    const { result } = renderHook(() => usePuzzleRush());
    act(() => result.current.start("blitz_3m"));
    await waitFor(() => expect(result.current.queuedCount).toBe(3));
    act(() => result.current.solveCurrentPuzzle());
    act(() => result.current.recordIncorrectMove());

    act(() => result.current.reset());

    expect(result.current.status).toBe("idle");
    expect(result.current.score).toBe(0);
    expect(result.current.strikes).toBe(0);
    expect(result.current.history).toEqual([]);
    expect(result.current.currentPuzzle).toBeNull();
    expect(result.current.queuedCount).toBe(0);
    expect(result.current.remainingMs).toBe(PUZZLE_RUSH_BLITZ_MS);
    expect(ticker.stop).toHaveBeenCalled();
  });
});
