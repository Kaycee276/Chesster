import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import CreateTournamentModal from "../CreateTournamentModal";
import { createTournament } from "../../api/tournamentApi";
import { useWalletStore } from "../../store/walletStore";

vi.mock("../../api/tournamentApi", () => ({
  createTournament: vi.fn(),
}));

const WALLET = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const CREATED = {
  id: "t-1",
  title: "Friday Blitz",
  entry_fee: 10,
  prize_pool: 80,
  max_players: 8,
  status: "open" as const,
};

function localInputValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function renderModal(onClose = vi.fn(), onCreated = vi.fn()) {
  render(
    <MemoryRouter initialEntries={["/tournaments"]}>
      <Routes>
        <Route
          path="/tournaments"
          element={<CreateTournamentModal onClose={onClose} onCreated={onCreated} />}
        />
        <Route path="/tournaments/:id/bracket" element={<div>Bracket destination</div>} />
      </Routes>
    </MemoryRouter>,
  );
  return { onClose, onCreated };
}

function fillDetails(name = "Friday Blitz", maxPlayers = "8") {
  fireEvent.change(screen.getByLabelText("Tournament name"), { target: { value: name } });
  fireEvent.change(screen.getByLabelText("Max players"), { target: { value: maxPlayers } });
}

function goToReview(entryFee = "10") {
  fillDetails();
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  fireEvent.change(screen.getByLabelText("Entry fee (XLM)"), { target: { value: entryFee } });
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
}

describe("CreateTournamentModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useWalletStore.setState({
      address: WALLET,
      isConnected: true,
      walletType: "freighter",
      sessionStatus: "connected",
    });
    vi.mocked(createTournament).mockResolvedValue(CREATED);
  });

  it("blocks empty titles and non-power-of-two knockout sizes inline", () => {
    renderModal();

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Name must be at least 3 characters");
    expect(screen.getByLabelText("Tournament name")).toBeInTheDocument();

    fillDetails("Friday Blitz", "6");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(
      screen.getByText("Knockout brackets require 4, 8, 16, or 32 players"),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Entry fee (XLM)")).not.toBeInTheDocument();
  });

  it("blocks negative fees and start times less than ten minutes away", () => {
    renderModal();
    fillDetails();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    fireEvent.change(screen.getByLabelText("Entry fee (XLM)"), { target: { value: "-5" } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Entry fee cannot be negative")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Entry fee (XLM)"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("Start time (local)"), {
      target: { value: localInputValue(new Date(Date.now() - 60 * 60 * 1000)) },
    });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Start time must be at least 10 minutes from now")).toBeInTheDocument();
    expect(screen.queryByText("Tournament summary")).not.toBeInTheDocument();
  });

  it("previews the prize pool and protocol fee", () => {
    renderModal();
    fillDetails("Friday Blitz", "8");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.change(screen.getByLabelText("Entry fee (XLM)"), { target: { value: "10" } });

    expect(screen.getByText("Estimated prize pool (8 players)")).toBeInTheDocument();
    expect(screen.getByText("80 XLM")).toBeInTheDocument();
    expect(screen.getByText("−4 XLM")).toBeInTheDocument();
    expect(screen.getByText("76 XLM")).toBeInTheDocument();
  });

  it("requires a connected wallet before submission", () => {
    useWalletStore.setState({ address: null, isConnected: false, sessionStatus: "disconnected" });
    renderModal();
    goToReview();

    expect(screen.getByText("Connect your wallet to host")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create tournament" })).toBeDisabled();
  });

  it("creates the tournament and navigates to its bracket", async () => {
    const { onClose, onCreated } = renderModal();
    goToReview("10");

    expect(screen.getByText("Tournament summary")).toBeInTheDocument();
    const submit = screen.getByRole("button", { name: "Create tournament" });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);

    expect(createTournament).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Friday Blitz",
        format: "knockout",
        maxPlayers: 8,
        entryFee: 10,
        timeControlPreset: "5+0",
        coordinatorAddress: WALLET,
        startsAt: expect.any(String),
      }),
    );
    const payload = vi.mocked(createTournament).mock.calls[0][0];
    expect(Date.parse(payload.startsAt)).toBeGreaterThan(Date.now() + 9 * 60 * 1000);
    expect(await screen.findByText("Bracket destination")).toBeInTheDocument();
    expect(onCreated).toHaveBeenCalledWith(CREATED);
    expect(onClose).toHaveBeenCalled();
  });

  it("closes on Escape", () => {
    const { onClose } = renderModal();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });
});
