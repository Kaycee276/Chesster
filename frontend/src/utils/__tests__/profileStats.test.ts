import { describe, expect, it } from "vitest";
import type { PlayerProfile, RecentGame } from "../../api/profileApi";
import {
	calculateOpeningStats,
	formatWinRate,
	getProfileView,
	getTopOpenings,
	PROFILE_TABS,
	RECENT_GAMES_LIMIT,
	shortenAddress,
	winRate,
} from "../profileStats";

function makeGame(overrides: Partial<RecentGame> = {}): RecentGame {
	return {
		gameCode: "g1",
		opponentAddress: "GABC",
		opponentName: "Opponent",
		result: "win",
		mode: "blitz",
		color: "white",
		ratingChange: 12,
		playedAt: "2026-01-01T00:00:00Z",
		openingName: "Sicilian Defense",
		openingEco: "B20",
		status: "finished",
		...overrides,
	};
}

function makeProfile(overrides: Partial<PlayerProfile> = {}): PlayerProfile {
	return {
		address: "GABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890",
		username: "makuo",
		avatarUrl: null,
		rating: 1500,
		stats: { games: 10, wins: 6, draws: 2, losses: 2 },
		modes: {
			blitz: {
				games: 4,
				wins: 3,
				draws: 0,
				losses: 1,
				rating: 1550,
				ratingHistory: [{ date: "2026-01-01T00:00:00Z", rating: 1550 }],
			},
		},
		ratingHistory: [{ date: "2026-01-01T00:00:00Z", rating: 1500 }],
		recentGames: [
			makeGame({ gameCode: "g1", mode: "blitz", result: "win" }),
			makeGame({ gameCode: "g2", mode: "rapid", result: "draw", openingName: "French Defense", openingEco: "C00" }),
		],
		...overrides,
	};
}

describe("winRate & formatWinRate", () => {
	it("guards against zero games", () => {
		const empty = { games: 0, wins: 0, draws: 0, losses: 0 };
		expect(winRate(empty)).toBeNull();
		expect(formatWinRate(empty)).toBe("–");
	});

	it("formats integer and fractional win rates", () => {
		expect(winRate({ games: 4, wins: 4, draws: 0, losses: 0 })).toBe(100);
		expect(formatWinRate({ games: 4, wins: 4, draws: 0, losses: 0 })).toBe("100%");
		expect(formatWinRate({ games: 3, wins: 2, draws: 0, losses: 1 })).toBe("66.7%");
	});
});

describe("calculateOpeningStats", () => {
	it("returns empty array for empty games or invalid/non-positive limits", () => {
		expect(calculateOpeningStats([])).toEqual([]);
		expect(calculateOpeningStats([makeGame()], 0)).toEqual([]);
		expect(calculateOpeningStats([makeGame()], Number.NaN)).toEqual([]);
	});

	it("filters out incomplete games and normalizes missing openings and invalid ECOs", () => {
		const games: RecentGame[] = [
			makeGame({ status: "active", result: "win" }),
			makeGame({ status: "completed", result: "draw", openingName: "  ", openingEco: "bad" }),
			makeGame({ status: undefined, result: "loss", openingName: undefined, openingEco: "z99" }),
			makeGame({ status: "finished", result: "win", openingName: "Ruy Lopez", openingEco: " c60 " }),
		];
		const stats = getTopOpenings(games, 5);
		expect(stats).toEqual([
			{ name: "Unknown Opening", eco: null, total: 2, wins: 0, losses: 1, draws: 1, winRate: 0 },
			{ name: "Ruy Lopez", eco: "C60", total: 1, wins: 1, losses: 0, draws: 0, winRate: 100 },
		]);
	});

	it("sorts ties deterministically by name then ECO and respects limit", () => {
		const games: RecentGame[] = [
			makeGame({ openingName: "Sicilian", openingEco: "B20", result: "win" }),
			makeGame({ openingName: "French", openingEco: "C10", result: "loss" }),
			makeGame({ openingName: "French", openingEco: "C00", result: "win" }),
		];
		expect(calculateOpeningStats(games, 2.9)).toEqual([
			{ name: "French", eco: "C00", total: 1, wins: 1, losses: 0, draws: 0, winRate: 100 },
			{ name: "French", eco: "C10", total: 1, wins: 0, losses: 1, draws: 0, winRate: 0 },
		]);
	});
});

describe("getProfileView", () => {
	it("returns overall stats and slices recent games to RECENT_GAMES_LIMIT for 'all'", () => {
		const manyGames = Array.from({ length: RECENT_GAMES_LIMIT + 3 }, (_, i) =>
			makeGame({ gameCode: `g${i}` }),
		);
		const profile = makeProfile({ recentGames: manyGames });
		const view = getProfileView(profile, "all");
		expect(view.stats).toEqual(profile.stats);
		expect(view.rating).toBe(1500);
		expect(view.recentGames).toHaveLength(RECENT_GAMES_LIMIT);
		expect(view.openingSampleSize).toBe(RECENT_GAMES_LIMIT + 3);
	});

	it("returns mode-specific stats when present and safe empty fallbacks when absent", () => {
		const profile = makeProfile();
		const blitzView = getProfileView(profile, "blitz");
		expect(blitzView.rating).toBe(1550);
		expect(blitzView.recentGames.map((g) => g.gameCode)).toEqual(["g1"]);

		const bulletView = getProfileView(profile, "bullet");
		expect(bulletView.stats).toEqual({ games: 0, wins: 0, draws: 0, losses: 0 });
		expect(bulletView.rating).toBeNull();
		expect(bulletView.ratingHistory).toEqual([]);
		expect(bulletView.recentGames).toEqual([]);
	});

	it("exposes expected tabs", () => {
		expect(PROFILE_TABS.map((t) => t.key)).toEqual(["all", "bullet", "blitz", "rapid", "tournament"]);
	});
});

describe("shortenAddress", () => {
	it("shortens addresses longer than 12 characters and leaves short ones intact", () => {
		expect(shortenAddress("GABCDEFGHIJKLM")).toBe("GABC…JKLM");
		expect(shortenAddress("G1234567890")).toBe("G1234567890");
	});
});
