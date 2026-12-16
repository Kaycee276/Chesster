import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import StatusPage from "./StatusPage";
import { LatencySparkline } from "../components/LatencySparkline";
import { buildSparklinePath, getSparklineColor } from "../utils/sparkline";

// Mock socket
vi.mock("../api/socket", () => ({
	getSocket: vi.fn(() => ({
		connected: true,
		on: vi.fn(),
		off: vi.fn(),
	})),
}));

afterEach(cleanup);

describe("StatusPage", () => {
	beforeEach(() => {
		vi.restoreAllMocks();
		global.fetch = vi.fn().mockImplementation((url: string) => {
			if (url.includes("/api/status")) {
				return Promise.resolve({
					ok: true,
					status: 200,
					statusText: "OK",
					json: () =>
						Promise.resolve({
							status: "healthy",
							uptime: 3600,
							environment: "production",
							services: {
								database: { status: "healthy", database: "Neon PostgreSQL", responseTime: 80 },
								stellarRpc: { status: "healthy", network: "testnet", latestLedger: 5000000, responseTime: 120 },
							},
						}),
				});
			}
			return Promise.resolve({
				ok: true,
				status: 200,
				statusText: "OK",
				json: () => Promise.resolve({ status: "ok" }),
			});
		});
	});

	it("renders the page title and top-level navigation", async () => {
		render(
			<MemoryRouter>
				<StatusPage />
			</MemoryRouter>,
		);

		await waitFor(() => {
			expect(screen.getByText("Chesster System Status")).toBeInTheDocument();
		});
		expect(screen.getByText(/return to chess lobby/i)).toBeInTheDocument();
	});

	it("renders subsystem metric cards and status banner", async () => {
		render(
			<MemoryRouter>
				<StatusPage />
			</MemoryRouter>,
		);

		await waitFor(() => {
			expect(screen.getByText(/All Systems Are Fully Operational/i)).toBeInTheDocument();
		});

		expect(screen.getByText("API Server")).toBeInTheDocument();
		expect(screen.getByText("Neon PostgreSQL")).toBeInTheDocument();
		expect(screen.getByText("Stellar / Soroban")).toBeInTheDocument();
		expect(screen.getByText("Live Moves")).toBeInTheDocument();
	});

	it("displays endpoint rows clearly", async () => {
		render(
			<MemoryRouter>
				<StatusPage />
			</MemoryRouter>,
		);

		await waitFor(() => {
			expect(screen.getByText("Backend API Server")).toBeInTheDocument();
			expect(screen.getByText("Matchmaking & Game Lobby")).toBeInTheDocument();
			expect(screen.getByText("Tournament System")).toBeInTheDocument();
			expect(screen.getByText("Leaderboard & Player Ratings")).toBeInTheDocument();
		});
	});

	it("handles degraded and failed endpoints gracefully", async () => {
		global.fetch = vi.fn().mockImplementation((url: string) => {
			if (url.includes("/health")) {
				return Promise.resolve({
					ok: false,
					status: 503,
					statusText: "Service Unavailable",
					json: () => Promise.reject(new Error("Down")),
				});
			}
			return Promise.resolve({
				ok: true,
				status: 200,
				statusText: "OK",
				json: () => Promise.resolve({ status: "ok" }),
			});
		});

		render(
			<MemoryRouter>
				<StatusPage />
			</MemoryRouter>,
		);

		await waitFor(() => {
			expect(screen.getByText(/Service Disruption Detected|Some Services Experiencing Delays/i)).toBeInTheDocument();
		});
	});

	it("renders latency sparklines with threshold colors", () => {
		expect(getSparklineColor(80)).toBe("#10b981");
		expect(getSparklineColor(250)).toBe("#f59e0b");
		expect(getSparklineColor(650)).toBe("#ef4444");
		expect(buildSparklinePath([40, 80, 120], 80, 22)).toMatch(/^M 0\.00 /);

		render(<LatencySparkline samples={[45, 110, 95]} label="API trend" />);
		const svg = screen.getByRole("img", { name: "API trend" });
		expect(svg).toBeInTheDocument();
		expect(svg.querySelector("path")).toHaveAttribute("stroke", "#10b981");
	});

	it("exports diagnostics JSON when clicking Download Diagnostics", async () => {
		sessionStorage.clear();
		const createObjectURL = vi.fn(() => "blob:diagnostics");
		const revokeObjectURL = vi.fn();
		vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL });
		const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

		render(
			<MemoryRouter>
				<StatusPage />
			</MemoryRouter>,
		);

		await waitFor(() => {
			expect(screen.getAllByTestId("latency-sparkline").length).toBeGreaterThan(0);
		});

		const downloadBtn = screen.getByRole("button", { name: /download diagnostics/i });
		fireEvent.click(downloadBtn);

		expect(createObjectURL).toHaveBeenCalledTimes(1);
		expect(clickSpy).toHaveBeenCalledTimes(1);
		expect(revokeObjectURL).toHaveBeenCalledWith("blob:diagnostics");

		clickSpy.mockRestore();
		vi.unstubAllGlobals();
	});
});
