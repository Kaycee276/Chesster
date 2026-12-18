import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { useGameStore } from "../../src/store/gameStore";
import { useThemeStore } from "../../src/store/themeStore";
import { SpectatorBoard } from "../../src/pages/SpectatorPage";
import { getPieceAssetUrl } from "../../src/services/pieceThemeService";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import SideBetPanel from "../../src/components/SideBetPanel";
import { useSpectatorAnnouncements } from "../../src/hooks/useBoardAnnouncements";
import * as stellarService from "../../src/services/stellarService";
import type { GameState } from "../../src/types/game";

const toastSpy = vi.hoisted(() => vi.fn());

vi.mock("../../src/services/stellarService", async () => {
  const actual = await vi.importActual<typeof import("../../src/services/stellarService")>(
    "../../src/services/stellarService"
  );
  return {
    ...actual,
    getSidePool: vi.fn(),
    getSideBetStake: vi.fn(),
    buildPlaceSideBetTx: vi.fn(),
    buildClaimSideBetTx: vi.fn(),
    signAndSubmitEscrowTx: vi.fn(),
    mapWalletError: vi.fn(() => ({ category: "unknown", message: "Transaction failed." })),
  };
});

// Mock dependencies
vi.mock("../../src/api/gameApi", () => ({
  api: {
    getGame: vi.fn(() =>
      Promise.resolve({
        success: true,
        data: {
          board_state: Array(8).fill(Array(8).fill(".")),
          current_turn: "white",
          status: "waiting",
          in_check: false,
          winner: null,
          end_reason: null,
          draw_offer: null,
          captured_white: [],
          captured_black: [],
          time_control_seconds: 600,
          wager_amount: null,
          token_address: null,
          escrow_status: null,
        },
      })
    ),
    joinGame: vi.fn(() =>
      Promise.resolve({ success: true, data: { game_code: "TEST001" } })
    ),
    getMoves: vi.fn(() => Promise.resolve({ success: true, data: [] })),
    getChatHistory: vi.fn(() => Promise.resolve({ success: true, data: [] })),
  },
}));

vi.mock("../../src/api/socket", () => ({
  socketService: {
    connect: vi.fn(),
    joinGame: vi.fn(),
    onGameUpdate: vi.fn(),
    onChatMessage: vi.fn(),
    onSpectatorCountUpdate: vi.fn(),
    offGameUpdate: vi.fn(),
    offChatMessage: vi.fn(),
    offSpectatorCountUpdate: vi.fn(),
    leaveGame: vi.fn(),
    disconnect: vi.fn(),
  },
}));

vi.mock("../../src/store/walletStore", () => ({
  useWalletStore: vi.fn(() => ({
    address: "GABC1234567890",
    isConnected: true,
    connect: vi.fn(),
  })),
}));

vi.mock("../../src/store/toastStore", () => ({
  useToastStore: Object.assign(
    vi.fn(() => ({ addToast: toastSpy })),
    { getState: () => ({ addToast: toastSpy }) },
  ),
}));

vi.mock("../../src/hooks/useGraceCountdown", () => ({
  useGraceCountdown: vi.fn(() => 60),
}));

describe("GamePage - Spectator Badge", () => {
  beforeEach(() => {
    useGameStore.setState({
      spectatorCount: 0,
      spectatorList: [],
    });
  });

  // Note: Full integration tests for the badge require the entire ChessBoard
  // component to be mounted, which is tested at a component level.
  // These unit tests focus on state management.

  it("badge displays zero when no spectators", () => {
    const state = useGameStore.getState();
    expect(state.spectatorCount).toBe(0);
  });

  it("badge count updates when spectators join", () => {
    useGameStore.getState().setSpectatorData(1, []);
    expect(useGameStore.getState().spectatorCount).toBe(1);

    useGameStore.getState().setSpectatorData(3, [
      { address: "GABC1", username: "Alice" },
      { address: "GDEF2", username: "Bob" },
      { address: "GXYZ3", username: null },
    ]);
    expect(useGameStore.getState().spectatorCount).toBe(3);
  });

  it("badge updates when spectators leave", () => {
    useGameStore.getState().setSpectatorData(5, []);
    expect(useGameStore.getState().spectatorCount).toBe(5);

    useGameStore.getState().setSpectatorData(3, []);
    expect(useGameStore.getState().spectatorCount).toBe(3);

    useGameStore.getState().setSpectatorData(0, []);
    expect(useGameStore.getState().spectatorCount).toBe(0);
  });

  it("spectator list is cleared when count goes to zero", () => {
    useGameStore.getState().setSpectatorData(2, [
      { address: "GABC1", username: "Alice" },
      { address: "GDEF2", username: "Bob" },
    ]);
    expect(useGameStore.getState().spectatorList.length).toBe(2);

    useGameStore.getState().setSpectatorData(0, []);
    expect(useGameStore.getState().spectatorList).toEqual([]);
  });

  it("spectator data is reset when leaving game", () => {
    useGameStore.getState().setSpectatorData(5, [
      { address: "GABC1", username: "Alice" },
    ]);
    expect(useGameStore.getState().spectatorCount).toBe(5);

    useGameStore.getState().leaveGame();

    const state = useGameStore.getState();
    expect(state.spectatorCount).toBe(0);
    expect(state.spectatorList).toEqual([]);
  });

  it("spectator list persists across store updates", () => {
    const spectators = [
      { address: "GABC1", username: "Alice" },
      { address: "GDEF2", username: "Bob" },
    ];
    useGameStore.getState().setSpectatorData(2, spectators);

    // Update another part of state
    useGameStore.getState().selectSquare([3, 3]);

    const state = useGameStore.getState();
    expect(state.spectatorCount).toBe(2);
    expect(state.spectatorList).toEqual(spectators);
  });

  it("handles rapid spectator changes", () => {
    // Simulate spectators joining and leaving rapidly
    for (let i = 0; i < 10; i++) {
      useGameStore.getState().setSpectatorData(i, []);
    }

    expect(useGameStore.getState().spectatorCount).toBe(9);

    for (let i = 9; i >= 0; i--) {
      useGameStore.getState().setSpectatorData(i, []);
    }

    expect(useGameStore.getState().spectatorCount).toBe(0);
  });

  it("maintains spectator list order", () => {
    const spectators = [
      { address: "ADDR1", username: "Alice" },
      { address: "ADDR2", username: "Bob" },
      { address: "ADDR3", username: "Charlie" },
    ];

    useGameStore.getState().setSpectatorData(3, spectators);

    const state = useGameStore.getState();
    expect(state.spectatorList[0].username).toBe("Alice");
    expect(state.spectatorList[1].username).toBe("Bob");
    expect(state.spectatorList[2].username).toBe("Charlie");
  });
});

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

describe("SpectatorBoard - SVG piece themes and coordinates (Issue #891)", () => {
  beforeEach(() => {
    useThemeStore.setState({ pieceSet: "standard", showCoordinates: true });
  });

  it("renders SVG piece images with accessible alt text instead of Unicode glyphs", () => {
    render(<SpectatorBoard board={START_BOARD} orientation="white" />);
    const images = screen.getAllByRole("img");
    expect(images).toHaveLength(32);
    const whiteKing = screen.getByAltText("White king");
    expect(whiteKing.getAttribute("src")).toBe(getPieceAssetUrl("standard", "K"));
    expect(whiteKing.getAttribute("src")).toMatch(/^data:image\/svg\+xml/);
    expect(screen.getAllByAltText("Black pawn")).toHaveLength(8);
    expect(screen.getByTestId("spectator-board").textContent).not.toMatch(/[\u2654-\u265F]/);
  });

  it("uses the selected piece theme from the theme store", () => {
    useThemeStore.setState({ pieceSet: "wood" });
    render(<SpectatorBoard board={START_BOARD} orientation="white" />);
    expect(screen.getByAltText("White queen").getAttribute("src")).toBe(getPieceAssetUrl("wood", "Q"));
  });

  it("renders rank and file labels for White orientation", () => {
    render(<SpectatorBoard board={START_BOARD} orientation="white" />);
    expect(screen.getAllByTestId("file-label").map((el) => el.textContent)).toEqual(
      ["a", "b", "c", "d", "e", "f", "g", "h"],
    );
    expect(screen.getAllByTestId("rank-label").map((el) => el.textContent)).toEqual(
      ["8", "7", "6", "5", "4", "3", "2", "1"],
    );
    const cells = screen.getAllByRole("gridcell");
    expect(cells[0]).toHaveAttribute("data-square", "a8");
    expect(cells[63]).toHaveAttribute("data-square", "h1");
  });

  it("flips pieces and coordinates for Black orientation", () => {
    render(<SpectatorBoard board={START_BOARD} orientation="black" />);
    expect(screen.getAllByTestId("file-label").map((el) => el.textContent)).toEqual(
      ["h", "g", "f", "e", "d", "c", "b", "a"],
    );
    expect(screen.getAllByTestId("rank-label").map((el) => el.textContent)).toEqual(
      ["1", "2", "3", "4", "5", "6", "7", "8"],
    );
    const cells = screen.getAllByRole("gridcell");
    expect(cells[0]).toHaveAttribute("data-square", "h1");
    expect(cells[0]).toHaveAccessibleName("White rook on h1");
    expect(cells[63]).toHaveAttribute("data-square", "a8");
  });

  it("hides coordinates when the preference is off", () => {
    useThemeStore.setState({ showCoordinates: false });
    render(<SpectatorBoard board={START_BOARD} orientation="white" />);
    expect(screen.queryAllByTestId("file-label")).toHaveLength(0);
    expect(screen.queryAllByTestId("rank-label")).toHaveLength(0);
const WHITE = "GAWHITEPLAYERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const BLACK = "GABLACKPLAYERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

function pool(overrides: Partial<stellarService.SidePoolSnapshot> = {}): stellarService.SidePoolSnapshot {
  return {
    whitePool: 30_000_000n,
    blackPool: 10_000_000n,
    bettingClosed: false,
    outcome: "open",
    feeBps: 0,
    ...overrides,
  };
}

describe("SpectatorPage - SideBetPanel (Issue #896)", () => {
  beforeEach(() => {
    vi.mocked(stellarService.getSidePool).mockReset();
    vi.mocked(stellarService.getSideBetStake).mockReset().mockResolvedValue({ white: 0n, black: 0n });
    vi.mocked(stellarService.buildPlaceSideBetTx).mockReset();
    vi.mocked(stellarService.buildClaimSideBetTx).mockReset();
    vi.mocked(stellarService.signAndSubmitEscrowTx).mockReset();
    toastSpy.mockReset();
  });

  it("renders pool totals and implied multipliers", async () => {
    vi.mocked(stellarService.getSidePool).mockResolvedValue(pool());
    render(<SideBetPanel gameCode="G1" whiteAddress={WHITE} blackAddress={BLACK} gameStatus="active" />);

    await waitFor(() => expect(screen.getByTestId("white-pool").textContent).toBe("3"));
    expect(screen.getByTestId("black-pool").textContent).toBe("1");
    expect(screen.getByTestId("white-multiplier").textContent).toBe("1.33x");
    expect(screen.getByTestId("black-multiplier").textContent).toBe("4.00x");
  });

  it("shows an em dash multiplier for an empty side", async () => {
    vi.mocked(stellarService.getSidePool).mockResolvedValue(pool({ blackPool: 0n }));
    render(<SideBetPanel gameCode="G1" whiteAddress={WHITE} blackAddress={BLACK} gameStatus="active" />);
    await waitFor(() => expect(screen.getByTestId("black-multiplier").textContent).toBe("—"));
  });

  it("places a wallet-signed side bet on the chosen side", async () => {
    vi.mocked(stellarService.getSidePool).mockResolvedValue(pool());
    const fakeTx = {} as never;
    vi.mocked(stellarService.buildPlaceSideBetTx).mockResolvedValue(fakeTx);
    vi.mocked(stellarService.signAndSubmitEscrowTx).mockResolvedValue("hash");

    render(<SideBetPanel gameCode="G1" whiteAddress={WHITE} blackAddress={BLACK} gameStatus="active" />);
    await waitFor(() => expect(screen.getByTestId("side-bet-status").textContent).toBe("Betting open"));

    fireEvent.click(screen.getByRole("radio", { name: "black" }));
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "2.5" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Bet on Black" }));
    });

    await waitFor(() => expect(stellarService.signAndSubmitEscrowTx).toHaveBeenCalled());
    expect(stellarService.buildPlaceSideBetTx).toHaveBeenCalledWith(
      expect.objectContaining({ gameCode: "G1", chosenPlayer: BLACK, amountStroops: 25_000_000n })
    );
    expect(toastSpy).toHaveBeenCalledWith("Side bet placed on Black", "success");
  });

  it("surfaces transaction errors through a toast", async () => {
    vi.mocked(stellarService.getSidePool).mockResolvedValue(pool());
    vi.mocked(stellarService.buildPlaceSideBetTx).mockRejectedValue(new Error("boom"));

    render(<SideBetPanel gameCode="G1" whiteAddress={WHITE} blackAddress={BLACK} gameStatus="active" />);
    await waitFor(() => expect(screen.getByTestId("side-bet-status").textContent).toBe("Betting open"));
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "1" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Bet on White" }));
    });

    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith("Transaction failed.", "error"));
  });

  it("disables betting once betting is closed", async () => {
    vi.mocked(stellarService.getSidePool).mockResolvedValue(pool({ bettingClosed: true }));
    render(<SideBetPanel gameCode="G1" whiteAddress={WHITE} blackAddress={BLACK} gameStatus="active" />);
    await waitFor(() => expect(screen.getByTestId("side-bet-status").textContent).toBe("Betting closed"));
    expect(screen.getByLabelText("Amount")).toBeDisabled();
  });

  it("disables betting once the match is finished", async () => {
    vi.mocked(stellarService.getSidePool).mockResolvedValue(pool());
    render(<SideBetPanel gameCode="G1" whiteAddress={WHITE} blackAddress={BLACK} gameStatus="finished" />);
    await waitFor(() =>
      expect(screen.getByTestId("side-bet-status").textContent).toBe("Match finished · awaiting settlement")
    );
    expect(screen.getByLabelText("Amount")).toBeDisabled();
  });

  it("offers Claim Payout to a winning bettor", async () => {
    vi.mocked(stellarService.getSidePool).mockResolvedValue(pool({ outcome: "white_won", bettingClosed: true }));
    vi.mocked(stellarService.getSideBetStake).mockResolvedValue({ white: 10_000_000n, black: 0n });
    vi.mocked(stellarService.buildClaimSideBetTx).mockResolvedValue({} as never);
    vi.mocked(stellarService.signAndSubmitEscrowTx).mockResolvedValue("hash");

    render(<SideBetPanel gameCode="G1" whiteAddress={WHITE} blackAddress={BLACK} gameStatus="finished" />);
    const button = await screen.findByRole("button", { name: "Claim Payout" });
    await act(async () => {
      fireEvent.click(button);
    });
    await waitFor(() => expect(stellarService.buildClaimSideBetTx).toHaveBeenCalledWith("G1", "GABC1234567890"));
  });

  it("offers Claim Refund when the pool is refunded", async () => {
    vi.mocked(stellarService.getSidePool).mockResolvedValue(pool({ outcome: "refund", bettingClosed: true }));
    vi.mocked(stellarService.getSideBetStake).mockResolvedValue({ white: 0n, black: 5_000_000n });
    render(<SideBetPanel gameCode="G1" whiteAddress={WHITE} blackAddress={BLACK} gameStatus="finished" />);
    expect(await screen.findByRole("button", { name: "Claim Refund" })).toBeInTheDocument();
  });
});

function spectatorGame(overrides: Partial<GameState> = {}): GameState {
  const board = [
    ["r", "n", "b", "q", "k", "b", "n", "r"],
    ["p", "p", "p", "p", "p", "p", "p", "p"],
    [".", ".", ".", ".", ".", ".", ".", "."],
    [".", ".", ".", ".", ".", ".", ".", "."],
    [".", ".", ".", ".", ".", ".", ".", "."],
    [".", ".", ".", ".", ".", ".", ".", "."],
    ["P", "P", "P", "P", "P", "P", "P", "P"],
    ["R", "N", "B", "Q", "K", "B", "N", "R"],
  ];
  return {
    board_state: board,
    current_turn: "white",
    status: "active",
    in_check: false,
    winner: null,
    end_reason: null,
    ...overrides,
  } as GameState;
}

describe("SpectatorPage - ARIA live move announcements (Issue #894)", () => {
  it("does not announce the initial snapshot", () => {
    const { result } = renderHook(({ game }) => useSpectatorAnnouncements(game), {
      initialProps: { game: spectatorGame() },
    });
    expect(result.current).toBe("");
  });

  it("announces an incoming move", () => {
    const start = spectatorGame();
    const { result, rerender } = renderHook(({ game }) => useSpectatorAnnouncements(game), {
      initialProps: { game: start },
    });
    const board = start.board_state.map((row) => [...row]);
    board[6][4] = ".";
    board[4][4] = "P";
    rerender({
      game: spectatorGame({
        board_state: board,
        current_turn: "black",
        last_move: { from: [6, 4], to: [4, 4], piece: "P" },
      }),
    });
    expect(result.current.toLowerCase()).toContain("white pawn");
    expect(result.current.toLowerCase()).toContain("e4");
  });

  it("falls back to SAN text when no last_move is present", () => {
    const { result, rerender } = renderHook(
      ({ game, san }) => useSpectatorAnnouncements(game, san),
      { initialProps: { game: spectatorGame(), san: null as string | null } },
    );
    rerender({ game: spectatorGame({ current_turn: "black" }), san: "e4" });
    expect(result.current).toBe("White played e4.");
  });

  it("announces the game result", () => {
    const { result, rerender } = renderHook(({ game }) => useSpectatorAnnouncements(game), {
      initialProps: { game: spectatorGame() },
    });
    rerender({ game: spectatorGame({ status: "finished", winner: "draw" }) });
    expect(result.current).toBe("Game drawn.");
  });

  it("renders the announcement in a polite, atomic live region", () => {
    function Region({ game }: { game: GameState }) {
      const text = useSpectatorAnnouncements(game);
      return <div className="sr-only" aria-live="polite" aria-atomic="true" data-testid="live">{text}</div>;
    }
    const { rerender } = render(<Region game={spectatorGame()} />);
    rerender(<Region game={spectatorGame({ status: "finished", winner: "white" })} />);
    const region = screen.getByTestId("live");
    expect(region).toHaveAttribute("aria-live", "polite");
    expect(region.textContent).toBe("Game over. white wins.");
  });
});
