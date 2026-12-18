import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import AchievementShelf from "../AchievementShelf";
import { fetchPlayerAchievements, type PlayerAchievements } from "../../api/profileApi";

vi.mock("../../api/profileApi", () => ({
  fetchPlayerAchievements: vi.fn(),
}));

const ADDRESS = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

const DATA: PlayerAchievements = {
  walletAddress: ADDRESS,
  unlockedCount: 2,
  totalCount: 4,
  completionPercentage: 50,
  achievements: [
    {
      key: "FIRST_WIN",
      title: "First Blood",
      description: "Win your first rated game.",
      category: "combat",
      tier: "bronze",
      xpReward: 100,
      unlocked: true,
      unlockedAt: "2026-01-02T00:00:00.000Z",
    },
    {
      key: "TACTICIAN_STREAK",
      title: "Tactician Streak",
      description: "Reach a 7-day puzzle solve streak.",
      category: "tactics",
      tier: "silver",
      xpReward: 200,
      unlocked: false,
      unlockedAt: null,
    },
    {
      key: "CENTURION",
      title: "Centurion",
      description: "Complete 100 rated games.",
      category: "combat",
      tier: "platinum",
      xpReward: 500,
      unlocked: false,
      unlockedAt: null,
    },
    {
      key: "PUZZLE_MASTER",
      title: "Grand Tactician",
      description: "Solve 50 tactical puzzles.",
      category: "tactics",
      tier: "gold",
      xpReward: 300,
      unlocked: true,
      unlockedAt: "2026-03-04T00:00:00.000Z",
    },
  ],
};

describe("AchievementShelf", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(fetchPlayerAchievements).mockResolvedValue(DATA);
  });

  it("renders unlocked and locked tier badges with completion summary", async () => {
    render(<AchievementShelf address={ADDRESS} />);
    expect(screen.getByLabelText("Loading achievements")).toBeInTheDocument();

    expect(await screen.findByText("2 of 4 unlocked · 50% complete")).toBeInTheDocument();
    expect(screen.getByTestId("achievement-FIRST_WIN")).toHaveAttribute("data-unlocked", "true");
    expect(screen.getByTestId("achievement-FIRST_WIN")).toHaveAttribute("data-tier", "bronze");
    expect(screen.getByTestId("achievement-TACTICIAN_STREAK")).toHaveAttribute("data-unlocked", "false");
    expect(screen.getByTestId("achievement-TACTICIAN_STREAK")).toHaveAttribute("data-tier", "silver");
    expect(screen.getByTestId("achievement-CENTURION")).toHaveAttribute("data-tier", "platinum");
  });

  it("reveals accessible tooltips on keyboard focus and hides them on blur", async () => {
    render(<AchievementShelf address={ADDRESS} />);
    const card = await screen.findByTestId("achievement-FIRST_WIN");
    const tooltip = document.getElementById(card.getAttribute("aria-describedby") ?? "");
    expect(tooltip).not.toBeNull();
    expect(tooltip).toHaveClass("sr-only");

    fireEvent.focus(card);
    expect(tooltip).not.toHaveClass("sr-only");
    expect(tooltip).toHaveTextContent("Win your first rated game.");
    expect(tooltip).toHaveTextContent("Unlocked");

    fireEvent.blur(card);
    expect(tooltip).toHaveClass("sr-only");
  });

  it("filters badges by status and category", async () => {
    render(<AchievementShelf address={ADDRESS} />);
    await screen.findByTestId("achievement-FIRST_WIN");

    fireEvent.click(screen.getByRole("button", { name: "Unlocked" }));
    expect(screen.getByTestId("achievement-FIRST_WIN")).toBeInTheDocument();
    expect(screen.getByTestId("achievement-PUZZLE_MASTER")).toBeInTheDocument();
    expect(screen.queryByTestId("achievement-TACTICIAN_STREAK")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Locked" }));
    expect(screen.getByTestId("achievement-TACTICIAN_STREAK")).toBeInTheDocument();
    expect(screen.getByTestId("achievement-CENTURION")).toBeInTheDocument();
    expect(screen.queryByTestId("achievement-FIRST_WIN")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Filter achievements by category"), {
      target: { value: "tactics" },
    });
    expect(screen.getByTestId("achievement-TACTICIAN_STREAK")).toBeInTheDocument();
    expect(screen.queryByTestId("achievement-CENTURION")).not.toBeInTheDocument();
  });

  it("shows an empty state when the player has no achievements", async () => {
    vi.mocked(fetchPlayerAchievements).mockResolvedValue({
      walletAddress: ADDRESS,
      achievements: [],
      unlockedCount: 0,
      totalCount: 0,
      completionPercentage: 0,
    });
    render(<AchievementShelf address={ADDRESS} />);
    expect(await screen.findByText("No achievements available yet.")).toBeInTheDocument();
  });
});
