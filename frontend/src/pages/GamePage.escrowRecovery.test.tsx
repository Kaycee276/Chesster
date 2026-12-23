import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, act } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import GamePage from "./GamePage";
import { useGameStore } from "../store/gameStore";
import { useWalletStore } from "../store/walletStore";
import { useToastStore } from "../store/toastStore";
import { api } from "../api/gameApi";
import * as stellar from "../services/stellarService";
import { EMERGENCY_TIMEOUT_SECONDS, MATCH_STATUS } from "../utils/escrowRecovery";

vi.mock("../components/ChessBoard", () => ({ default: () => <div data-testid="board" /> }));
vi.mock("../components/DisconnectBanner", () => ({ default: () => null }));
vi.mock("../components/WalletDropdown", () => ({ default: () => null }));
vi.mock("../api/socket", () => ({
  socketService: {
    onOpponentReconnecting: vi.fn(),
    onOpponentReconnected: vi.fn(),
    offOpponentReconnecting: vi.fn(),
    offOpponentReconnected: vi.fn(),
  },
}));
vi.mock("../api/gameApi", () => ({
  api: {
    getGame: vi.fn(),
    getEscrowMatch: vi.fn(),
    getEscrowDispute: vi.fn(),
  },
}));
vi.mock("../services/stellarService", () => ({
  depositXLM: vi.fn(),
  raiseDispute: vi.fn(),
  claimEmergencyRefund: vi.fn(),
  cancelExpiredMatch: vi.fn(),
}));

const ME = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const OPP = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const NOW_SEC = 1_800_000_000;

function mockEscrow(opts: { createdAt: number; status?: number; dispute?: object }) {
  vi.mocked(api.getEscrowMatch).mockResolvedValue({
    success: true,
    data: { player1: ME, player2: OPP, createdAt: opts.createdAt, status: opts.status ?? MATCH_STATUS.Active },
  });
  vi.mocked(api.getEscrowDispute).mockResolvedValue({
    success: true,
    data: opts.dispute ?? { disputed: false },
  });
}

async function openModal() {
  render(
    <MemoryRouter initialEntries={["/game/ABC123"]}>
      <Routes>
        <Route path="/game/:gameCode" element={<GamePage />} />
      </Routes>
    </MemoryRouter>
  );
  fireEvent.click(await screen.findByTestId("escrow-recovery-trigger"));
  await screen.findByRole("dialog");
}

describe("GamePage escrow recovery modal (#899)", () => {
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(NOW_SEC * 1000);
    useToastStore.setState({ toasts: [] });
    useWalletStore.setState({ address: ME, isConnected: true } as never);
    useGameStore.setState({
      gameCode: "ABC123",
      playerColor: "white",
      rejoinGame: vi.fn(),
    } as never);
    vi.mocked(api.getGame).mockResolvedValue({ success: true, data: { wager_amount: 10 } });
    vi.mocked(stellar.raiseDispute).mockResolvedValue("hash-dispute");
    vi.mocked(stellar.claimEmergencyRefund).mockResolvedValue("hash-refund");
    vi.mocked(stellar.cancelExpiredMatch).mockResolvedValue("hash-cancel");
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("hides the escrow trigger for free games", async () => {
    vi.mocked(api.getGame).mockResolvedValue({ success: true, data: { wager_amount: null } });
    render(
      <MemoryRouter initialEntries={["/game/ABC123"]}>
        <Routes>
          <Route path="/game/:gameCode" element={<GamePage />} />
        </Routes>
      </MemoryRouter>
    );
    await screen.findByTestId("board");
    await waitFor(() => expect(api.getGame).toHaveBeenCalled());
    expect(screen.queryByTestId("escrow-recovery-trigger")).toBeNull();
  });

  it("disables the emergency refund with a live countdown before 72h", async () => {
    // 1h 0m 0s short of the 72h unlock.
    mockEscrow({ createdAt: NOW_SEC - (EMERGENCY_TIMEOUT_SECONDS - 3600) });
    await openModal();

    const refund = await screen.findByTestId("refund-button");
    expect((refund as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("refund-countdown").textContent).toBe("01h 00m 00s");
    expect((screen.getByTestId("dispute-button") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(refund);
    expect(stellar.claimEmergencyRefund).not.toHaveBeenCalled();
  });

  it("enables the emergency refund once 72h have passed and submits a signed claim", async () => {
    mockEscrow({ createdAt: NOW_SEC - EMERGENCY_TIMEOUT_SECONDS - 5 });
    await openModal();

    const refund = (await screen.findByTestId("refund-button")) as HTMLButtonElement;
    await waitFor(() => expect(refund.disabled).toBe(false));
    expect(screen.getByTestId("refund-countdown").textContent).toBe("Unlocked");

    await act(async () => {
      fireEvent.click(refund);
    });
    expect(stellar.claimEmergencyRefund).toHaveBeenCalledWith("ABC123", ME);
    await waitFor(() =>
      expect(useToastStore.getState().toasts.some((t) => /emergency refund claimed/i.test(t.message))).toBe(true)
    );
  });

  it("raises a dispute and confirms with a toast", async () => {
    mockEscrow({ createdAt: NOW_SEC - 1000 });
    await openModal();

    const dispute = (await screen.findByTestId("dispute-button")) as HTMLButtonElement;
    await act(async () => {
      fireEvent.click(dispute);
    });
    expect(stellar.raiseDispute).toHaveBeenCalledWith("ABC123", ME);
    await waitFor(() =>
      expect(useToastStore.getState().toasts.some((t) => /dispute raised/i.test(t.message))).toBe(true)
    );
  });

  it("blocks refund and a second dispute while a dispute is locked", async () => {
    mockEscrow({
      createdAt: NOW_SEC - EMERGENCY_TIMEOUT_SECONDS - 5,
      dispute: { status: 0, statusLabel: "locked", raisedBy: OPP, releaseAt: NOW_SEC + 7200 },
    });
    await openModal();

    await waitFor(() => expect(screen.getByTestId("dispute-status").textContent).toBe("Locked"));
    expect(screen.getByTestId("dispute-countdown").textContent).toBe("02h 00m 00s");
    expect((screen.getByTestId("refund-button") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("dispute-button") as HTMLButtonElement).disabled).toBe(true);
  });

  it("lets the creator cancel an unjoined match only after 24h", async () => {
    vi.mocked(api.getEscrowMatch).mockResolvedValue({
      success: true,
      data: { player1: ME, player2: null, createdAt: NOW_SEC - 3600, status: MATCH_STATUS.Pending },
    });
    vi.mocked(api.getEscrowDispute).mockResolvedValue({ success: true, data: { disputed: false } });
    await openModal();

    const cancel = (await screen.findByTestId("cancel-button")) as HTMLButtonElement;
    expect(cancel.disabled).toBe(true);
    expect(screen.getByTestId("cancel-countdown").textContent).toBe("23h 00m 00s");
  });

  it("shows an error when escrow state cannot be loaded", async () => {
    vi.mocked(api.getEscrowMatch).mockResolvedValue({ success: false, error: "Escrow contract not configured" });
    vi.mocked(api.getEscrowDispute).mockResolvedValue({ success: true, data: { disputed: false } });
    await openModal();
    expect((await screen.findByRole("alert")).textContent).toContain("Escrow contract not configured");
  });
});
