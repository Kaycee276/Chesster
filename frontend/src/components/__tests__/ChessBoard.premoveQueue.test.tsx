import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import ChessBoard from "../ChessBoard";
import { useGameStore } from "../../store/gameStore";
import { BoardAnnotations } from "../BoardAnnotations";

afterEach(cleanup);

describe("BoardAnnotations premove queue (#898)", () => {
  it("renders one arrow per queued premove in order", () => {
    render(
      <BoardAnnotations
        boardPx={400}
        highlights={[]}
        arrows={[]}
        premoves={[
          { from: [6, 4], to: [4, 4] },
          { from: [7, 6], to: [5, 5] },
          { from: [6, 3], to: [4, 3] },
        ]}
      />
    );
    expect(screen.getByTestId("premove-arrow")).toBeTruthy();
    expect(screen.getByTestId("premove-arrow-2")).toBeTruthy();
    expect(screen.getByTestId("premove-arrow-3")).toBeTruthy();
    expect(screen.queryByTestId("premove-arrow-4")).toBeNull();
  });

  it("renders nothing without annotations or premoves", () => {
    const { container } = render(
      <BoardAnnotations boardPx={400} highlights={[]} arrows={[]} premoves={[]} />
    );
    expect(container.querySelector("svg")).toBeNull();
  });
});

describe("ChessBoard multi-premove queue (#898)", () => {
  const START_BOARD = [
    ["r", "n", "b", "q", "k", "b", "n", "r"],
    ["p", "p", "p", "p", "p", "p", "p", "p"],
    [".", ".", ".", ".", ".", ".", ".", "."],
    [".", ".", ".", ".", ".", ".", ".", "."],
    [".", ".", ".", ".", ".", ".", ".", "."],
    [".", ".", ".", ".", ".", ".", ".", "."],
    ["P", "P", "P", "P", "P", "P", "P", "P"],
    ["R", "N", "B", "Q", "K", "B", "N", "R"],
  ];
  const square = (row: number, col: number) => screen.getByTestId(`square-${row}-${col}`);
  const click = (row: number, col: number) => fireEvent.click(square(row, col));

  beforeEach(() => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      () =>
        ({ left: 0, top: 0, right: 400, bottom: 400, width: 400, height: 400, x: 0, y: 0 }) as DOMRect
    );
    useGameStore.setState({
      gameCode: "TEST01",
      board: START_BOARD.map((r) => [...r]),
      playerColor: "white",
      currentTurn: "black", // opponent to move -> clicks queue premoves
      status: "active",
      selectedSquare: null,
      premoveQueue: [],
      viewingIndex: null,
      moveHistory: [],
      fetchGameState: vi.fn().mockResolvedValue(undefined),
      loadMoveHistory: vi.fn().mockResolvedValue(undefined),
    } as never);
  });

  afterEach(() => vi.restoreAllMocks());

  function renderBoard() {
    return render(
      <MemoryRouter>
        <ChessBoard />
      </MemoryRouter>
    );
  }

  it("queues three premoves with numbered badges and refuses a fourth", () => {
    renderBoard();
    click(6, 4); // e2
    click(4, 4); // e4
    click(7, 6); // g1
    click(5, 5); // f3
    click(6, 3); // d2
    click(4, 3); // d4

    expect(useGameStore.getState().premoveQueue).toHaveLength(3);
    expect(square(6, 4).getAttribute("data-premove-order")).toBe("1");
    expect(square(4, 4).getAttribute("data-premove-order")).toBe("1");
    expect(square(5, 5).getAttribute("data-premove-order")).toBe("2");
    expect(square(4, 3).getAttribute("data-premove-order")).toBe("3");
    expect(screen.getByTestId("premove-badge-4-3").textContent).toBe("3");

    click(6, 2); // c2
    click(4, 2); // c4 -> queue full
    expect(useGameStore.getState().premoveQueue).toHaveLength(3);
    expect(screen.getByTestId("premove-banner").textContent).toContain("3 premoves queued");
  });

  it("chains a second premove from the projected square", () => {
    renderBoard();
    click(6, 4);
    click(4, 4); // e2-e4
    click(4, 4); // select the (projected) pawn on e4
    click(3, 4); // e4-e5
    expect(useGameStore.getState().premoveQueue.map((p) => p.to)).toEqual([
      [4, 4],
      [3, 4],
    ]);
  });

  it("cancels the whole queue with a right-click on the board", () => {
    renderBoard();
    click(6, 4);
    click(4, 4);
    click(7, 6);
    click(5, 5);
    expect(useGameStore.getState().premoveQueue).toHaveLength(2);

    fireEvent.contextMenu(screen.getByRole("grid"));
    expect(useGameStore.getState().premoveQueue).toEqual([]);
  });

  it("cancels the whole queue when a square is right-pressed", () => {
    renderBoard();
    click(6, 4);
    click(4, 4);
    fireEvent.mouseDown(square(2, 2), { button: 2 });
    expect(useGameStore.getState().premoveQueue).toEqual([]);
  });
});
