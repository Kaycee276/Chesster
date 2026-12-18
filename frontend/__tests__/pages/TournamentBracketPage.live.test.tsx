import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor, within, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom";
import { MemoryRouter, Route, Routes } from "react-router-dom";

type Handlers = {
  onTournamentUpdated?: (data: unknown) => void;
  onBracketMatchUpdated?: (data: unknown) => void;
  onConnectionChange?: (connected: boolean) => void;
};

const socketMocks = vi.hoisted(() => {
  const state: { handlers: Handlers; unsubscribe: ReturnType<typeof vi.fn> } = {
    handlers: {},
    unsubscribe: vi.fn(),
  };
  return {
    state,
    socketService: {
      connect: vi.fn(),
      joinTournament: vi.fn(),
      leaveTournament: vi.fn(),
      onTournamentBracketUpdates: vi.fn((handlers: Handlers) => {
        state.handlers = handlers;
        handlers.onConnectionChange?.(true);
        return state.unsubscribe;
      }),
    },
  };
});

vi.mock("../../src/api/socket", () => ({ socketService: socketMocks.socketService }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string | { defaultValue?: string }) =>
      typeof fallback === "string" ? fallback : fallback?.defaultValue ?? key,
  }),
}));

const fetchTournamentById = vi.hoisted(() => vi.fn());
vi.mock("../../src/api/tournamentApi", async () => {
  const actual = await vi.importActual<typeof import("../../src/api/tournamentApi")>(
    "../../src/api/tournamentApi",
  );
  return { ...actual, fetchTournamentById };
});

import TournamentBracketPage from "../../src/pages/TournamentBracketPage";
import { getRoundLabels, upsertBracketMatch } from "../../src/utils/tournamentRounds";

function bracket(rounds: number) {
  const matches = [];
  for (let round = 1; round <= rounds; round++) {
    const count = 2 ** (rounds - round);
    for (let position = 1; position <= count; position++) {
      matches.push({
        id: `r${round}-m${position}`,
        round,
        position,
        player_one: round === 1 ? `P${position * 2 - 1}` : null,
        player_two: round === 1 ? `P${position * 2}` : null,
        winner: null,
        status: round === 1 ? "live" : "pending",
        game_code: round === 1 ? `G${position}` : null,
      });
    }
  }
  return matches;
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/tournaments/t1/bracket"]}>
      <Routes>
        <Route path="/tournaments/:tournamentId/bracket" element={<TournamentBracketPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("getRoundLabels (Issue #895)", () => {
  it("labels a single-round bracket as Finals", () => {
    expect(getRoundLabels(1)).toEqual(["Finals"]);
  });

  it("labels an 8-player (3-round) bracket", () => {
    expect(getRoundLabels(3)).toEqual(["Quarterfinals", "Semifinals", "Finals"]);
  });

  it("labels a 16-player (4-round) bracket", () => {
    expect(getRoundLabels(4)).toEqual(["Round of 16", "Quarterfinals", "Semifinals", "Finals"]);
  });

  it("labels a 32-player (5-round) bracket", () => {
    expect(getRoundLabels(5)).toEqual(["Round 1", "Round of 16", "Quarterfinals", "Semifinals", "Finals"]);
  });

  it("labels 6+ round brackets with numbered early rounds", () => {
    expect(getRoundLabels(6)).toEqual([
      "Round 1", "Round 2", "Round of 16", "Quarterfinals", "Semifinals", "Finals",
    ]);
  });

  it("passes translation keys through the translator", () => {
    const t = vi.fn((key: string, fallback: string) => `${key}|${fallback}`);
    expect(getRoundLabels(2, t)).toEqual(["tournament.semifinals|Semifinals", "tournament.finals|Finals"]);
  });
});

describe("upsertBracketMatch", () => {
  it("replaces an existing match and keeps order", () => {
    const matches = bracket(2);
    const next = upsertBracketMatch(matches as never, { ...matches[0], winner: "P1", status: "completed" } as never);
    expect(next[0]).toMatchObject({ id: "r1-m1", winner: "P1", status: "completed" });
    expect(next).toHaveLength(matches.length);
  });
});

describe("TournamentBracketPage live updates (Issue #895)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    socketMocks.state.handlers = {};
  });

  it("renders accurate headers for a 16-player bracket", async () => {
    fetchTournamentById.mockResolvedValue({ id: "t1", title: "Cup", max_players: 16, bracket_matches: bracket(4) });
    renderPage();
    for (const label of ["Round of 16", "Quarterfinals", "Semifinals", "Finals"]) {
      expect(await screen.findByRole("heading", { level: 2, name: label })).toBeInTheDocument();
    }
  });

  it("renders accurate headers for a 32-player bracket", async () => {
    fetchTournamentById.mockResolvedValue({ id: "t1", title: "Cup", max_players: 32, bracket_matches: bracket(5) });
    renderPage();
    expect(await screen.findByRole("heading", { level: 2, name: "Round 1" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Round of 16" })).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(5);
  });

  it("joins the tournament room and shows the live indicator", async () => {
    fetchTournamentById.mockResolvedValue({ id: "t1", title: "Cup", max_players: 8, bracket_matches: bracket(3) });
    renderPage();
    await screen.findByText("Cup");
    expect(socketMocks.socketService.joinTournament).toHaveBeenCalledWith("t1");
    expect(screen.getByTestId("bracket-live-indicator")).toHaveTextContent("Live");
  });

  it("applies a live match-winner update without reloading", async () => {
    fetchTournamentById.mockResolvedValue({ id: "t1", title: "Cup", max_players: 4, bracket_matches: bracket(2) });
    renderPage();
    await screen.findByText("Cup");
    expect(fetchTournamentById).toHaveBeenCalledTimes(1);

    act(() => {
      socketMocks.state.handlers.onBracketMatchUpdated?.({
        tournamentId: "t1",
        match: { id: "r2-m1", round: 2, position: 1, player_one: "P1", player_two: "P3", status: "in_progress", game_code: "GF" },
      });
    });

    const finals = screen.getByRole("heading", { level: 2, name: "Finals" }).parentElement as HTMLElement;
    await waitFor(() => expect(within(finals).getByText("P3")).toBeInTheDocument());
    expect(within(finals).getByRole("link", { name: /watch as spectator/i })).toHaveAttribute("href", "/spectate/GF");
    expect(fetchTournamentById).toHaveBeenCalledTimes(1);
  });

  it("replaces the bracket on a tournament_updated event", async () => {
    fetchTournamentById.mockResolvedValue({ id: "t1", title: "Cup", max_players: 4, bracket_matches: bracket(2) });
    renderPage();
    await screen.findByText("Cup");

    const updated = bracket(2).map((m) => (m.id === "r1-m2" ? { ...m, winner_address: "P4", status: "completed" } : m));
    act(() => {
      socketMocks.state.handlers.onTournamentUpdated?.({ tournamentId: "t1", bracket_matches: updated });
    });
    await waitFor(() => expect(screen.getByText("P4")).toHaveClass("text-(--accent-primary)"));
  });

  it("ignores updates for a different tournament", async () => {
    fetchTournamentById.mockResolvedValue({ id: "t1", title: "Cup", max_players: 4, bracket_matches: bracket(2) });
    renderPage();
    await screen.findByText("Cup");
    act(() => {
      socketMocks.state.handlers.onBracketMatchUpdated?.({
        tournamentId: "other",
        match: { id: "r2-m1", round: 2, position: 1, player_one: "ZZZ", status: "live" },
      });
    });
    expect(screen.queryByText("ZZZ")).not.toBeInTheDocument();
  });

  it("refetches with the manual refresh button", async () => {
    fetchTournamentById.mockResolvedValue({ id: "t1", title: "Cup", max_players: 4, bracket_matches: bracket(2) });
    renderPage();
    await screen.findByText("Cup");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Refresh bracket" }));
    });
    expect(fetchTournamentById).toHaveBeenCalledTimes(2);
  });

  it("unsubscribes and leaves the room on unmount", async () => {
    fetchTournamentById.mockResolvedValue({ id: "t1", title: "Cup", max_players: 4, bracket_matches: bracket(2) });
    const { unmount } = renderPage();
    await screen.findByText("Cup");
    unmount();
    expect(socketMocks.state.unsubscribe).toHaveBeenCalled();
    expect(socketMocks.socketService.leaveTournament).toHaveBeenCalledWith("t1");
  });
});
