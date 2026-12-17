import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import HeadToHeadBanner from "../HeadToHeadBanner";
import { fetchHeadToHead, type HeadToHeadSummary } from "../../api/profileApi";

vi.mock("../../api/profileApi", () => ({
  fetchHeadToHead: vi.fn(),
}));

const ME = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const OPPONENT = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBWHF";

const SUMMARY: HeadToHeadSummary = {
  playerA: ME,
  playerB: OPPONENT,
  totalGames: 10,
  playerAWins: 5,
  playerBWins: 3,
  draws: 2,
  netWagerDeltaPlayerA: 12,
  averageMoveCount: 42,
  currentStreak: { player: ME, count: 2 },
  recentMatches: [
    {
      gameCode: "GAME123",
      playedAt: "2026-03-01T12:00:00.000Z",
      result: "win",
      color: "white",
      wagerAmount: 10,
      moveCount: 40,
    },
    {
      gameCode: "GAME456",
      playedAt: "2026-02-20T12:00:00.000Z",
      result: "loss",
      color: "black",
      wagerAmount: 2,
      moveCount: 55,
    },
  ],
};

function renderBanner(
  currentUserAddress: string | null = ME,
  opponentAddress: string | null = OPPONENT,
) {
  return render(
    <MemoryRouter>
      <HeadToHeadBanner
        currentUserAddress={currentUserAddress}
        opponentAddress={opponentAddress}
        opponentName="Rival"
      />
    </MemoryRouter>,
  );
}

function isSummaryLine(_content: string, element: Element | null) {
  return element?.tagName === "P" && /You 5\s+–\s+2\s+–\s+3\s+Rival/.test(element.textContent ?? "");
}

describe("HeadToHeadBanner", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(fetchHeadToHead).mockResolvedValue(SUMMARY);
  });

  it("stays hidden on the connected user's own profile", () => {
    const { container } = renderBanner(ME, ME);
    expect(container).toBeEmptyDOMElement();
    expect(fetchHeadToHead).not.toHaveBeenCalled();
  });

  it("renders the W/D/L split, net wager delta, and expandable match drawer", async () => {
    renderBanner();
    expect(screen.getByLabelText("Loading head-to-head record")).toBeInTheDocument();

    expect(await screen.findByText(isSummaryLine)).toBeInTheDocument();
    expect(screen.getByText("+12 XLM")).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: "Record: 5 wins, 2 draws, 3 losses" }),
    ).toBeInTheDocument();

    const toggle = screen.getByRole("button", { name: "Show recent matches (2)" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    const links = screen.getAllByRole("link", { name: "Analyze game" });
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/analysis/GAME123",
      "/analysis/GAME456",
    ]);
    expect(screen.getByText("Win")).toBeInTheDocument();
    expect(screen.getByText("Loss")).toBeInTheDocument();
  });

  it("shows a graceful empty state when no matches exist", async () => {
    vi.mocked(fetchHeadToHead).mockResolvedValue({
      ...SUMMARY,
      totalGames: 0,
      playerAWins: 0,
      playerBWins: 0,
      draws: 0,
      netWagerDeltaPlayerA: 0,
      recentMatches: [],
    });
    renderBanner();

    expect(
      await screen.findByText("No matches played against this opponent yet"),
    ).toBeInTheDocument();
    expect(screen.getByText("0 XLM")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /recent matches/i })).not.toBeInTheDocument();
  });

  it("falls back cleanly and retries after a request failure", async () => {
    vi.mocked(fetchHeadToHead).mockRejectedValueOnce(new Error("offline"));
    renderBanner();

    expect(await screen.findByText("Rivalry stats are unavailable right now.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText(isSummaryLine)).toBeInTheDocument();
    expect(fetchHeadToHead).toHaveBeenCalledTimes(2);
  });
});
