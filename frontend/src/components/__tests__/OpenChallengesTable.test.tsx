import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/gameApi";
import { fetchPlayerProfile } from "../../api/profileApi";
import { socketService, type OpenChallenge } from "../../api/socket";
import { fetchAccountBalances } from "../../services/stellarService";
import { useGameStore } from "../../store/gameStore";
import { useToastStore } from "../../store/toastStore";
import OpenChallengesTable from "../OpenChallengesTable";

vi.mock("../../api/gameApi", () => ({
  api: {
    getPendingGames: vi.fn(),
    cancelGame: vi.fn(),
  },
}));

vi.mock("../../api/profileApi", () => ({
  fetchPlayerProfile: vi.fn(),
}));

vi.mock("../../services/stellarService", () => ({
  fetchAccountBalances: vi.fn(),
}));

vi.mock("../../api/socket", () => ({
  socketService: {
    connect: vi.fn(),
    joinLobbyFeed: vi.fn(),
    leaveLobbyFeed: vi.fn(),
    onChallengeCreated: vi.fn(),
    offChallengeCreated: vi.fn(),
    onChallengeRemoved: vi.fn(),
    offChallengeRemoved: vi.fn(),
    onChallengeMatched: vi.fn(),
    offChallengeMatched: vi.fn(),
    onLobbyConnect: vi.fn(),
    offLobbyConnect: vi.fn(),
  },
}));

const PLAYER = "GBUYERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const OTHER = "GSELLERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

function makeChallenge(overrides: Partial<OpenChallenge> = {}): OpenChallenge {
  return {
    gameCode: "OPEN01",
    creatorAddress: OTHER,
    creatorUsername: "Alice",
    creatorElo: 1200,
    timeControlSeconds: 600,
    timeIncrementSeconds: 0,
    variant: "standard",
    wagerAmount: 0,
    tokenSymbol: "XLM",
    tokenAddress: null,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

function renderTable(
  props: Partial<React.ComponentProps<typeof OpenChallengesTable>> = {},
) {
  return render(
    <OpenChallengesTable
      currentPlayerAddress={PLAYER}
      onJoin={vi.fn()}
      {...props}
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  useGameStore.setState({ socketStatus: "connected" });
  useToastStore.setState({ toasts: [] });
  vi.mocked(api.getPendingGames).mockResolvedValue({ success: true, data: [] });
  vi.mocked(api.cancelGame).mockResolvedValue({ success: true, data: {} });
  vi.mocked(fetchPlayerProfile).mockResolvedValue({ rating: 1200 } as never);
  vi.mocked(fetchAccountBalances).mockResolvedValue([{ assetCode: "XLM", balance: "100" }]);
});

afterEach(() => {
  cleanup();
});

describe("OpenChallengesTable", () => {
  it("updates the table from real-time created, removed, and matched events", async () => {
    vi.mocked(api.getPendingGames).mockResolvedValue({
      success: true,
      data: [makeChallenge({ gameCode: "INITIAL" })],
    });

    renderTable();
    expect(await screen.findByTestId("challenge-row-INITIAL")).toBeInTheDocument();
    expect(socketService.connect).toHaveBeenCalled();
    expect(socketService.joinLobbyFeed).toHaveBeenCalled();

    const createdHandler = vi.mocked(socketService.onChallengeCreated).mock.calls[0][0];
    const removedHandler = vi.mocked(socketService.onChallengeRemoved).mock.calls[0][0];
    const matchedHandler = vi.mocked(socketService.onChallengeMatched).mock.calls[0][0];

    act(() => {
      createdHandler(makeChallenge({ gameCode: "LIVE01", creatorUsername: "Bob" }));
    });
    expect(screen.getByTestId("challenge-row-LIVE01")).toBeInTheDocument();

    act(() => removedHandler({ gameCode: "INITIAL", reason: "cancelled" }));
    expect(screen.queryByTestId("challenge-row-INITIAL")).not.toBeInTheDocument();

    act(() => matchedHandler({ gameCode: "LIVE01", reason: "matched", matchedBy: PLAYER }));
    expect(screen.queryByTestId("challenge-row-LIVE01")).not.toBeInTheDocument();
  });

  it("filters challenges by wager, time control, variant, and Elo range", async () => {
    vi.mocked(api.getPendingGames).mockResolvedValue({
      success: true,
      data: [
        makeChallenge({ gameCode: "FREE", creatorElo: 1200, timeControlSeconds: 300 }),
        makeChallenge({
          gameCode: "WAGERED",
          creatorElo: 1300,
          timeControlSeconds: 120,
          variant: "chess960",
          wagerAmount: 25,
        }),
        makeChallenge({
          gameCode: "FAR",
          creatorElo: 1750,
          timeControlSeconds: 1200,
          variant: "king_of_the_hill",
        }),
      ],
    });

    renderTable();
    await screen.findByTestId("challenge-row-FREE");
    expect(screen.queryByTestId("challenge-row-FAR")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Wager filter: Wagered" }));
    expect(screen.getByTestId("challenge-row-WAGERED")).toBeInTheDocument();
    expect(screen.queryByTestId("challenge-row-FREE")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Time control filter: Bullet" }));
    expect(screen.getByTestId("challenge-row-WAGERED")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Filter by variant"), {
      target: { value: "chess960" },
    });
    expect(screen.getByTestId("challenge-row-WAGERED")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Wager filter: All" }));
    fireEvent.click(screen.getByRole("button", { name: "Time control filter: All" }));
    fireEvent.change(screen.getByLabelText("Filter by variant"), {
      target: { value: "all" },
    });
    fireEvent.change(screen.getByLabelText("Elo range"), { target: { value: "1000" } });
    expect(screen.getByTestId("challenge-row-FAR")).toBeInTheDocument();
  });

  it("highlights the player's own seek and cancels it with one click", async () => {
    const user = userEvent.setup();
    vi.mocked(api.getPendingGames).mockResolvedValue({
      success: true,
      data: [makeChallenge({ gameCode: "MINE", creatorAddress: PLAYER })],
    });
    vi.mocked(api.cancelGame).mockResolvedValue({ success: true, data: {} });

    renderTable();
    const row = await screen.findByTestId("challenge-row-MINE");
    expect(row).toHaveAttribute("data-own", "true");
    expect(screen.queryByRole("button", { name: "Join challenge MINE" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Cancel challenge MINE" }));

    await waitFor(() => {
      expect(api.cancelGame).toHaveBeenCalledWith("MINE", PLAYER);
      expect(screen.queryByTestId("challenge-row-MINE")).not.toBeInTheDocument();
    });
    expect(useToastStore.getState().toasts).toContainEqual(
      expect.objectContaining({ message: "Challenge cancelled", type: "success" }),
    );
  });

  it("requires confirmation and a sufficient balance before joining a wagered challenge", async () => {
    const user = userEvent.setup();
    const onJoin = vi.fn().mockResolvedValue(undefined);
    vi.mocked(api.getPendingGames).mockResolvedValue({
      success: true,
      data: [makeChallenge({ gameCode: "WAGER1", wagerAmount: 25, tokenSymbol: "XLM" })],
    });
    vi.mocked(fetchAccountBalances).mockResolvedValue([{ assetCode: "XLM", balance: "40" }]);

    renderTable({ onJoin });
    await screen.findByTestId("challenge-row-WAGER1");
    await user.click(screen.getByRole("button", { name: "Join challenge WAGER1" }));

    expect(screen.getByRole("dialog", { name: "Confirm wager" })).toBeInTheDocument();
    expect(onJoin).not.toHaveBeenCalled();
    const confirm = await screen.findByRole("button", { name: "Lock 25 XLM & Join" });
    await waitFor(() => expect(confirm).toBeEnabled());
    expect(screen.getByText(/Your XLM balance: 40 XLM/)).toBeInTheDocument();

    await user.click(confirm);

    await waitFor(() => {
      expect(onJoin).toHaveBeenCalledWith(expect.objectContaining({ gameCode: "WAGER1" }));
      expect(screen.queryByTestId("challenge-row-WAGER1")).not.toBeInTheDocument();
    });
  });

  it("removes stale rows and notifies the player after a 409 join conflict", async () => {
    const user = userEvent.setup();
    const conflict = Object.assign(new Error("Challenge is no longer available"), { status: 409 });
    const onJoin = vi.fn().mockRejectedValue(conflict);
    vi.mocked(api.getPendingGames).mockResolvedValue({
      success: true,
      data: [makeChallenge({ gameCode: "TAKEN1" })],
    });

    renderTable({ onJoin });
    await screen.findByTestId("challenge-row-TAKEN1");
    await user.click(screen.getByRole("button", { name: "Join challenge TAKEN1" }));

    await waitFor(() => {
      expect(screen.queryByTestId("challenge-row-TAKEN1")).not.toBeInTheDocument();
    });
    expect(useToastStore.getState().toasts).toContainEqual(
      expect.objectContaining({ message: "This challenge was already taken", type: "info" }),
    );
  });

  it("unsubscribes all lobby listeners and leaves the feed room on unmount", async () => {
    const { unmount } = renderTable();
    await waitFor(() => expect(socketService.onLobbyConnect).toHaveBeenCalled());

    const createdHandler = vi.mocked(socketService.onChallengeCreated).mock.calls[0][0];
    const removedHandler = vi.mocked(socketService.onChallengeRemoved).mock.calls[0][0];
    const matchedHandler = vi.mocked(socketService.onChallengeMatched).mock.calls[0][0];
    const connectHandler = vi.mocked(socketService.onLobbyConnect).mock.calls[0][0];

    unmount();

    expect(socketService.leaveLobbyFeed).toHaveBeenCalled();
    expect(socketService.offChallengeCreated).toHaveBeenCalledWith(createdHandler);
    expect(socketService.offChallengeRemoved).toHaveBeenCalledWith(removedHandler);
    expect(socketService.offChallengeMatched).toHaveBeenCalledWith(matchedHandler);
    expect(socketService.offLobbyConnect).toHaveBeenCalledWith(connectHandler);
  });
});
