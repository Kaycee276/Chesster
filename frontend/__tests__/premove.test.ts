import { describe, it, expect, beforeEach, vi } from "vitest";
import { INITIAL_BOARD } from "../src/utils/chessUtils";
import {
  MAX_PREMOVES,
  buildPremove,
  canEnqueuePremove,
  premoveOrder,
  projectPremoveBoard,
  type QueuedPremove,
} from "../src/utils/premoveQueue";
import { useGameStore } from "../src/store/gameStore";

const board = () => INITIAL_BOARD.map((r) => [...r]);

describe("Premove queueing (#473)", () => {
  it("registers a pawn push premove for white during black's turn", () => {
    expect(canEnqueuePremove(board(), [], [6, 4], [4, 4], "white")).toBe(true);
    expect(buildPremove(board(), [6, 4], [4, 4])).toEqual({ from: [6, 4], to: [4, 4] });
  });

  it("rejects queueing the opponent's piece or an empty square", () => {
    expect(canEnqueuePremove(board(), [], [1, 4], [3, 4], "white")).toBe(false);
    expect(canEnqueuePremove(board(), [], [6, 4], [4, 4], "black")).toBe(false);
    expect(canEnqueuePremove(board(), [], [4, 4], [3, 4], "white")).toBe(false);
  });

  it("rejects a geometrically illegal premove", () => {
    // e2 pawn cannot jump to e5.
    expect(canEnqueuePremove(board(), [], [6, 4], [3, 4], "white")).toBe(false);
  });

  it("defaults pawn promotions to queen", () => {
    const promo = Array.from({ length: 8 }, () => Array(8).fill("."));
    promo[1][0] = "P";
    expect(buildPremove(promo, [1, 0], [0, 0]).promotion).toBe("q");
  });

  it("allows premoving onto an own-occupied square (anticipated recapture)", () => {
    const b = board();
    b[3][3] = "P"; // our pawn on d5
    b[5][2] = "N"; // our knight on c3
    expect(canEnqueuePremove(b, [], [5, 2], [3, 3], "white")).toBe(true);
  });
});

describe("Multi-premove queue (#898)", () => {
  const e4: QueuedPremove = { from: [6, 4], to: [4, 4] };
  const nf3: QueuedPremove = { from: [7, 6], to: [5, 5] };
  const e5: QueuedPremove = { from: [4, 4], to: [3, 4] };

  it("projects the board through the queue so chained moves validate", () => {
    const projected = projectPremoveBoard(board(), [e4], "white");
    expect(projected[4][4]).toBe("P");
    expect(projected[6][4]).toBe(".");
    // e4-e5 only exists on the projected board, not the real one.
    expect(canEnqueuePremove(board(), [], e5.from, e5.to, "white")).toBe(false);
    expect(canEnqueuePremove(board(), [e4], e5.from, e5.to, "white")).toBe(true);
  });

  it("rejects a premove that the earlier queue made illegal", () => {
    // After e2-e4 the e2 square is empty, so nothing can be premoved from it.
    expect(canEnqueuePremove(board(), [e4], [6, 4], [5, 4], "white")).toBe(false);
  });

  it("caps the queue at three entries", () => {
    expect(MAX_PREMOVES).toBe(3);
    expect(canEnqueuePremove(board(), [e4, nf3, e5], [6, 3], [5, 3], "white")).toBe(false);
  });

  it("numbers queued squares in firing order", () => {
    expect(premoveOrder([e4, nf3, e5], [6, 4], "from")).toBe(1);
    expect(premoveOrder([e4, nf3, e5], [5, 5], "to")).toBe(2);
    expect(premoveOrder([e4, nf3, e5], [3, 4], "to")).toBe(3);
    expect(premoveOrder([e4, nf3, e5], [0, 0], "to")).toBeNull();
  });
});

describe("gameStore premove queue (#898)", () => {
  const e4: QueuedPremove = { from: [6, 4], to: [4, 4] };
  const nf3: QueuedPremove = { from: [7, 6], to: [5, 5] };
  const d4: QueuedPremove = { from: [6, 3], to: [4, 3] };
  const c4: QueuedPremove = { from: [6, 2], to: [4, 2] };

  beforeEach(() => {
    useGameStore.setState({
      premoveQueue: [],
      board: board(),
      playerColor: "white",
      currentTurn: "white",
      status: "active",
      selectedSquare: null,
    } as never);
  });

  it("enqueues in FIFO order and shifts from the head", () => {
    const s = useGameStore.getState();
    expect(s.enqueuePremove(e4)).toBe(true);
    expect(s.enqueuePremove(nf3)).toBe(true);
    expect(useGameStore.getState().premoveQueue).toEqual([e4, nf3]);
    expect(useGameStore.getState().shiftPremove()).toEqual(e4);
    expect(useGameStore.getState().premoveQueue).toEqual([nf3]);
    expect(useGameStore.getState().shiftPremove()).toEqual(nf3);
    expect(useGameStore.getState().shiftPremove()).toBeUndefined();
  });

  it("refuses a fourth premove and leaves the queue unchanged", () => {
    const s = useGameStore.getState();
    s.enqueuePremove(e4);
    s.enqueuePremove(nf3);
    s.enqueuePremove(d4);
    expect(useGameStore.getState().enqueuePremove(c4)).toBe(false);
    expect(useGameStore.getState().premoveQueue).toEqual([e4, nf3, d4]);
  });

  it("clearPremoves cancels the whole queue and the selection", () => {
    const s = useGameStore.getState();
    s.enqueuePremove(e4);
    s.enqueuePremove(nf3);
    useGameStore.setState({ selectedSquare: [6, 4] });
    useGameStore.getState().clearPremoves();
    expect(useGameStore.getState().premoveQueue).toEqual([]);
    expect(useGameStore.getState().selectedSquare).toBeNull();
  });

  it("an illegal head purges the entire queue without moving", async () => {
    const makeMove = vi.fn().mockResolvedValue(undefined);
    useGameStore.setState({ makeMove } as never);
    const s = useGameStore.getState();
    // Pawn e2 -> e5 is not legal; the legal follow-up must not survive it.
    s.enqueuePremove({ from: [6, 4], to: [3, 4] });
    s.enqueuePremove(nf3);
    expect(await useGameStore.getState().tryExecutePremove()).toBe(false);
    expect(useGameStore.getState().premoveQueue).toEqual([]);
    expect(makeMove).not.toHaveBeenCalled();
  });

  it("a legal head fires alone and keeps the rest queued", async () => {
    const makeMove = vi.fn().mockResolvedValue(undefined);
    useGameStore.setState({ makeMove } as never);
    const s = useGameStore.getState();
    s.enqueuePremove(e4);
    s.enqueuePremove(nf3);
    expect(await useGameStore.getState().tryExecutePremove()).toBe(true);
    expect(makeMove).toHaveBeenCalledTimes(1);
    expect(makeMove).toHaveBeenCalledWith(e4.from, e4.to, undefined);
    expect(useGameStore.getState().premoveQueue).toEqual([nf3]);
  });

  it("does not fire while it is the opponent's turn", async () => {
    const makeMove = vi.fn();
    useGameStore.setState({ makeMove, currentTurn: "black" } as never);
    useGameStore.getState().enqueuePremove(e4);
    expect(await useGameStore.getState().tryExecutePremove()).toBe(false);
    expect(useGameStore.getState().premoveQueue).toEqual([e4]);
  });
});
