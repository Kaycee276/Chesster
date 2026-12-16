import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import LeaderboardPage from "./LeaderboardPage";
import type { LeaderboardEntry } from "../api/leaderboardApi";
import { useWalletStore } from "../store/walletStore";

vi.mock("../api/leaderboardApi", () => ({
	getLeaderboard: vi.fn(),
}));

import { getLeaderboard } from "../api/leaderboardApi";
const getLeaderboardMock = vi.mocked(getLeaderboard);

const entry = (over: Partial<LeaderboardEntry>): LeaderboardEntry => ({
	rank: 1,
	address: "GABC1234567890",
	username: "Magnus",
	elo: 2850,
	wins: 40,
	losses: 2,
	draws: 8,
	winRate: 0.8,
	totalEarnings: 125,
	...over,
});

const entries = [
	entry({ rank: 1, address: "GA", username: "Magnus", elo: 2850 }),
	entry({ rank: 2, address: "GB", username: "Hikaru", elo: 2800 }),
	entry({ rank: 3, address: "GC", username: "Fabiano", elo: 2790 }),
	entry({ rank: 4, address: "GD", username: "Ding", elo: 2780 }),
];

afterEach(cleanup);

describe("LeaderboardPage (#316)", () => {
	beforeEach(() => {
		getLeaderboardMock.mockReset();
		useWalletStore.setState({ address: null, isConnected: false });
	});

	it("shows the top-3 podium and the full table", async () => {
		getLeaderboardMock.mockResolvedValue(entries);
		render(
			<MemoryRouter>
				<LeaderboardPage />
			</MemoryRouter>,
		);

		await screen.findAllByText("Magnus");
		expect(screen.getByLabelText("Top three players")).toBeInTheDocument();
		expect(screen.getByRole("table")).toBeInTheDocument();
	});

	it("passes the selected time-control category to the API", async () => {
		getLeaderboardMock.mockResolvedValue(entries);
		const user = userEvent.setup();
		render(
			<MemoryRouter>
				<LeaderboardPage />
			</MemoryRouter>,
		);
		await screen.findAllByText("Magnus");

		await user.click(screen.getByRole("button", { name: "Blitz" }));
		await waitFor(() =>
			expect(getLeaderboardMock).toHaveBeenLastCalledWith("blitz"),
		);

		await user.click(screen.getByRole("button", { name: "Bullet" }));
		await waitFor(() =>
			expect(getLeaderboardMock).toHaveBeenLastCalledWith("bullet"),
		);

		await user.click(screen.getByRole("button", { name: "All" }));
		await waitFor(() =>
			expect(getLeaderboardMock).toHaveBeenLastCalledWith("all"),
		);
	});

	it("shows the Your Rank footer when the connected wallet is ranked", async () => {
		useWalletStore.setState({ address: "GD", isConnected: true });
		getLeaderboardMock.mockResolvedValue(entries);
		render(
			<MemoryRouter>
				<LeaderboardPage />
			</MemoryRouter>,
		);

		expect(await screen.findByText(/your rank/i)).toBeInTheDocument();
		expect(screen.getByText("#4")).toBeInTheDocument();
	});

	it("hides the Your Rank footer when the wallet is not ranked", async () => {
		useWalletStore.setState({ address: "GZZZ", isConnected: true });
		getLeaderboardMock.mockResolvedValue(entries);
		render(
			<MemoryRouter>
				<LeaderboardPage />
			</MemoryRouter>,
		);

		await screen.findAllByText("Magnus");
		expect(screen.queryByText(/your rank/i)).not.toBeInTheDocument();
	});

	it("filters players by search input and supports clearing empty results", async () => {
		getLeaderboardMock.mockResolvedValue(entries);
		const user = userEvent.setup();
		render(
			<MemoryRouter>
				<LeaderboardPage />
			</MemoryRouter>,
		);

		await screen.findAllByText("Magnus");
		const searchInput = screen.getByRole("searchbox", { name: /search players/i });
		await user.type(searchInput, "Hikaru");

		const rows = screen.getAllByRole("row");
		expect(rows).toHaveLength(2); // header + Hikaru
		expect(rows[1]).toHaveTextContent("Hikaru");

		await user.clear(searchInput);
		await user.type(searchInput, "NoSuchPlayerXYZ");
		expect(screen.getAllByText(/no players match/i)[0]).toBeInTheDocument();

		await user.click(screen.getAllByRole("button", { name: "Clear search" })[0]);
		expect(searchInput).toHaveValue("");
		expect(screen.getAllByRole("row")).toHaveLength(5); // header + 4 players
	});

	it("sorts columns and updates aria-sort attributes", async () => {
		const sortableEntries = [
			entry({ rank: 1, address: "GA", username: "Magnus", elo: 2850, winRate: 0.7, wins: 7, losses: 3, draws: 0, totalEarnings: 50 }),
			entry({ rank: 2, address: "GB", username: "Hikaru", elo: 2800, winRate: 0.9, wins: 9, losses: 1, draws: 0, totalEarnings: 300 }),
		];
		getLeaderboardMock.mockResolvedValue(sortableEntries);
		const user = userEvent.setup();
		render(
			<MemoryRouter>
				<LeaderboardPage />
			</MemoryRouter>,
		);

		await screen.findAllByText("Magnus");
		const eloHeader = screen.getByRole("columnheader", { name: /elo/i });
		expect(eloHeader).toHaveAttribute("aria-sort", "descending");

		await user.click(screen.getByRole("button", { name: "Elo" }));
		expect(eloHeader).toHaveAttribute("aria-sort", "ascending");
		let rows = screen.getAllByRole("row");
		expect(rows[1]).toHaveTextContent("Hikaru");

		await user.click(screen.getByRole("button", { name: "Earnings" }));
		const earningsHeader = screen.getByRole("columnheader", { name: /earnings/i });
		expect(earningsHeader).toHaveAttribute("aria-sort", "descending");
		rows = screen.getAllByRole("row");
		expect(rows[1]).toHaveTextContent("Hikaru");
	});

	it("scrolls to user row when clicking Jump to me", async () => {
		useWalletStore.setState({ address: "GD", isConnected: true });
		getLeaderboardMock.mockResolvedValue(entries);
		const scrollIntoViewMock = vi.fn();
		Element.prototype.scrollIntoView = scrollIntoViewMock;

		const user = userEvent.setup();
		render(
			<MemoryRouter>
				<LeaderboardPage />
			</MemoryRouter>,
		);

		const jumpBtn = await screen.findByRole("button", { name: /jump to me/i });
		await user.click(jumpBtn);
		expect(scrollIntoViewMock).toHaveBeenCalledTimes(1);
	});
});
