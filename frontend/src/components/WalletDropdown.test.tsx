import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const restore = vi.fn();
const connectKit = vi.fn();
const walletNetworkMock = vi.fn();
const fetchBalances = vi.fn();
vi.mock("../services/walletKit", () => ({
	NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
	getWalletNetwork: () => walletNetworkMock(),
	connectWithWalletKit: () => connectKit(),
	disconnectWalletKit: vi.fn().mockResolvedValue(undefined),
	restoreWalletKitConnection: (...args: unknown[]) => restore(...args),
}));
vi.mock("../services/stellarService", async (importOriginal) => ({
	...(await importOriginal<typeof import("../services/stellarService")>()),
	fetchAccountBalances: (address: string) => fetchBalances(address),
}));

import WalletDropdown from "./WalletDropdown";
import { BALANCE_TTL_MS, useWalletStore } from "../store/walletStore";
import { USDC_ISSUER } from "../services/stellarService";
import {
	LAST_WALLET_KEY,
	REFRESH_LEAD_MS,
	authFetch,
	checkAutoConnect,
	clearSession,
	getAccessToken,
	getSessionStatus,
	setAccessToken,
	trySilentReconnect,
} from "../services/walletService";

const wallet = { address: "GABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSTUVW", networkPassphrase: "net", walletType: "freighter" };

const TESTNET = "Test SDF Network ; September 2015";
const PUBLIC = "Public Global Stellar Network ; September 2015";

function resetStore() {
	clearSession();
	useWalletStore.getState().disconnect();
}

function renderDropdown() {
	return render(
		<MemoryRouter>
			<WalletDropdown />
		</MemoryRouter>,
	);
}

describe("wallet silent session recovery", () => {
	beforeEach(() => {
		localStorage.clear();
		restore.mockReset();
		fetchBalances.mockReset().mockResolvedValue([{ assetCode: "XLM", balance: "12.5" }]);
		walletNetworkMock.mockReset().mockResolvedValue(TESTNET);
		resetStore();
		delete (window as unknown as { freighterApi?: unknown }).freighterApi;
	});
	afterEach(() => {
		cleanup();
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("does nothing when no wallet was previously authorized", async () => {
		expect(await checkAutoConnect()).toBeNull();
		expect(restore).not.toHaveBeenCalled();
	});

	it("re-hydrates an allowed Freighter wallet without a popup", async () => {
		localStorage.setItem(LAST_WALLET_KEY, "freighter");
		const isAllowed = vi.fn().mockResolvedValue(true);
		(window as unknown as { freighterApi: unknown }).freighterApi = { isAllowed };
		restore.mockResolvedValue(wallet);

		expect(await checkAutoConnect()).toEqual(wallet);
		expect(isAllowed).toHaveBeenCalled();
	});

	it("hydrates directly when freighterApi.getPublicKey is available via trySilentReconnect", async () => {
		localStorage.setItem(LAST_WALLET_KEY, "freighter");
		const isAllowed = vi.fn().mockResolvedValue(true);
		const getPublicKey = vi.fn().mockResolvedValue(wallet.address);
		(window as unknown as { freighterApi: unknown }).freighterApi = { isAllowed, getPublicKey };

		expect(await trySilentReconnect()).toBe(true);
		expect(getPublicKey).toHaveBeenCalled();
		expect(restore).not.toHaveBeenCalled();
	});

	it("skips reconnect when Freighter permission was revoked", async () => {
		localStorage.setItem(LAST_WALLET_KEY, "freighter");
		(window as unknown as { freighterApi: unknown }).freighterApi = { isAllowed: vi.fn().mockResolvedValue({ isAllowed: false }) };

		expect(await checkAutoConnect()).toBeNull();
		expect(restore).not.toHaveBeenCalled();
	});

	it("treats a throwing permission check as not allowed", async () => {
		localStorage.setItem(LAST_WALLET_KEY, "freighter");
		(window as unknown as { freighterApi: unknown }).freighterApi = { isAllowed: vi.fn().mockRejectedValue(new Error("boom")) };
		expect(await checkAutoConnect()).toBeNull();
	});

	it("restores the wallet on app load and shows the Connected indicator", async () => {
		localStorage.setItem(LAST_WALLET_KEY, "lobstr");
		restore.mockResolvedValue({ ...wallet, walletType: "lobstr" });
		await useWalletStore.getState().checkConnection();
		renderDropdown();

		const indicator = await screen.findByTestId("session-status");
		expect(indicator).toHaveAttribute("data-status", "connected");
		expect(indicator).toHaveAttribute("aria-label", "Connected");
	});

	it("stays on the connect button when nothing can be restored", async () => {
		await useWalletStore.getState().checkConnection();
		renderDropdown();
		expect(useWalletStore.getState().sessionStatus).toBe("disconnected");
		expect(screen.getByRole("button", { name: "Connect wallet" })).toBeInTheDocument();
		expect(screen.queryByTestId("session-status")).toBeNull();
	});

	it("clears cached credentials on disconnect", () => {
		localStorage.setItem(LAST_WALLET_KEY, "freighter");
		setAccessToken("tok", 3600_000);
		useWalletStore.getState().disconnect();

		expect(localStorage.getItem(LAST_WALLET_KEY)).toBeNull();
		expect(getAccessToken()).toBeNull();
		expect(getSessionStatus()).toBe("disconnected");
	});
});

describe("token refresh", () => {
	beforeEach(() => {
		clearSession();
	});
	afterEach(() => {
		clearSession();
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("refreshes silently 10 minutes before a one hour token expires", async () => {
		vi.useFakeTimers();
		const fetchMock = vi.fn().mockResolvedValue(
			new Response(JSON.stringify({ token: "fresh", expiresIn: 3600 }), { status: 200 }),
		);
		vi.stubGlobal("fetch", fetchMock);

		setAccessToken("old", 3600_000);
		await vi.advanceTimersByTimeAsync(3600_000 - REFRESH_LEAD_MS - 1000);
		expect(fetchMock).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(1000);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(fetchMock.mock.calls[0][0]).toMatch(/\/api\/auth\/refresh$/);
		expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "POST", credentials: "include" });
		expect(getAccessToken()).toBe("fresh");
		expect(getSessionStatus()).toBe("connected");
	});

	it("retries a 401 once with a refreshed token", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(new Response("", { status: 401 }))
			.mockResolvedValueOnce(new Response(JSON.stringify({ token: "fresh", expiresIn: 3600 }), { status: 200 }))
			.mockResolvedValueOnce(new Response("ok", { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);
		setAccessToken("old", 3600_000);

		const response = await authFetch("/api/games");

		expect(response.status).toBe(200);
		expect(fetchMock).toHaveBeenCalledTimes(3);
		const retryHeaders = fetchMock.mock.calls[2][1].headers as Headers;
		expect(retryHeaders.get("Authorization")).toBe("Bearer fresh");
	});

	it("shares one refresh request across concurrent 401s", async () => {
		const fetchMock = vi.fn(async (url: string) => {
			if (String(url).endsWith("/api/auth/refresh")) {
				return new Response(JSON.stringify({ token: "fresh", expiresIn: 3600 }), { status: 200 });
			}
			return new Response("", { status: getAccessToken() === "fresh" ? 200 : 401 });
		});
		vi.stubGlobal("fetch", fetchMock);
		setAccessToken("old", 3600_000);

		const results = await Promise.all([authFetch("/a"), authFetch("/b"), authFetch("/c")]);

		expect(results.every((r) => r.status === 200)).toBe(true);
		expect(fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/api/auth/refresh"))).toHaveLength(1);
	});

	it("returns the 401 and marks the session disconnected when refresh fails", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(new Response("", { status: 401 }))
			.mockResolvedValueOnce(new Response("", { status: 401 }));
		vi.stubGlobal("fetch", fetchMock);
		setAccessToken("old", 3600_000);

		const response = await authFetch("/api/games");

		expect(response.status).toBe(401);
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(getAccessToken()).toBeNull();
		expect(getSessionStatus()).toBe("disconnected");
	});

	it("passes non-401 responses through without refreshing", async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response("nope", { status: 500 }));
		vi.stubGlobal("fetch", fetchMock);
		const response = await authFetch("/api/games");
		expect(response.status).toBe(500);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
});

describe("balances and network status", () => {
	const funded = [
		{ assetCode: "XLM", balance: "12.5" },
		{ assetCode: "USDC", balance: "3", assetIssuer: USDC_ISSUER },
	];

	beforeEach(() => {
		localStorage.clear();
		resetStore();
		fetchBalances.mockReset().mockResolvedValue(funded);
		walletNetworkMock.mockReset().mockResolvedValue(TESTNET);
		connectKit.mockReset();
		useWalletStore.setState({ address: wallet.address, isConnected: true, walletType: "freighter", sessionStatus: "connected" });
	});
	afterEach(() => {
		cleanup();
		vi.useRealTimers();
	});

	async function openDropdown() {
		renderDropdown();
		await act(async () => {});
		fireEvent.click(screen.getByTestId("session-status"));
	}

	it("shows XLM and USDC balances for a funded account", async () => {
		await openDropdown();

		expect(screen.getAllByText("12.50 XLM").length).toBeGreaterThan(0);
		expect(screen.getByText("3.00 USDC")).toBeInTheDocument();
		expect(screen.queryByRole("alert")).toBeNull();
		expect(screen.queryByRole("link", { name: /friendbot/i })).toBeNull();
	});

	it("ignores a USDC asset from another issuer", async () => {
		fetchBalances.mockResolvedValue([funded[0], { assetCode: "USDC", balance: "999", assetIssuer: "GFAKE" }]);
		await openDropdown();

		expect(screen.getByText("No USDC trustline")).toBeInTheDocument();
		expect(screen.queryByText("999.00 USDC")).toBeNull();
	});

	it("shows 0 XLM and a Friendbot link for an unfunded account", async () => {
		fetchBalances.mockResolvedValue([{ assetCode: "XLM", balance: "0", unfunded: true }]);
		await openDropdown();

		expect(screen.getAllByText("0 XLM").length).toBeGreaterThan(0);
		expect(screen.getByRole("link", { name: /friendbot/i })).toHaveAttribute(
			"href",
			`https://friendbot.stellar.org/?addr=${wallet.address}`,
		);
	});

	it("warns when the wallet is on a different network", async () => {
		walletNetworkMock.mockResolvedValue(PUBLIC);
		await openDropdown();

		expect(screen.getByRole("alert")).toHaveTextContent("Your wallet is on Mainnet. Switch it to Testnet");
		expect(screen.getByLabelText("Wrong wallet network")).toBeInTheDocument();
		expect(useWalletStore.getState().networkMismatch).toBe(true);
	});

	it("reports a failed load without claiming a zero balance", async () => {
		fetchBalances.mockRejectedValue(new Error("offline"));
		await openDropdown();

		expect(screen.getByText("Could not load balances.")).toBeInTheDocument();
		expect(screen.queryByText("0 XLM")).toBeNull();
	});

	it("caches balances for the TTL and refetches on manual refresh", async () => {
		vi.useFakeTimers();
		await openDropdown();
		expect(fetchBalances).toHaveBeenCalledTimes(1);

		await act(() => vi.advanceTimersByTimeAsync(BALANCE_TTL_MS - 5000));
		expect(fetchBalances).toHaveBeenCalledTimes(1);

		await act(() => vi.advanceTimersByTimeAsync(5000));
		expect(fetchBalances).toHaveBeenCalledTimes(2);

		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Refresh balances" }));
		});
		expect(fetchBalances).toHaveBeenCalledTimes(3);
	});

	it("drops the old session and balances when the account changes", async () => {
		const next = { ...wallet, address: "GNEXT", networkPassphrase: TESTNET };
		connectKit.mockResolvedValue(next);
		setAccessToken("old-account-token", 3600_000);
		await openDropdown();
		fetchBalances.mockResolvedValue([{ assetCode: "XLM", balance: "7" }]);

		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Change Account" }));
		});

		expect(useWalletStore.getState().address).toBe("GNEXT");
		expect(getAccessToken()).toBeNull();
		expect(getSessionStatus()).toBe("connected");
		expect(fetchBalances).toHaveBeenLastCalledWith("GNEXT");
		expect(screen.getByText("7.00 XLM")).toBeInTheDocument();
	});

	it("keeps the current account when the wallet picker is cancelled", async () => {
		connectKit.mockRejectedValue(new Error("cancelled"));
		setAccessToken("tok", 3600_000);

		await expect(useWalletStore.getState().switchAccount()).rejects.toThrow("cancelled");

		expect(useWalletStore.getState().address).toBe(wallet.address);
		expect(getAccessToken()).toBe("tok");
		clearSession();
	});

	it("discards a response that arrives after the account changed", async () => {
		let resolve: (value: unknown) => void = () => {};
		fetchBalances.mockReturnValueOnce(new Promise((r) => (resolve = r)));
		const request = useWalletStore.getState().refreshBalances();
		useWalletStore.getState().disconnect();
		resolve(funded);
		await request;

		expect(useWalletStore.getState().balances).toBeNull();
	});
});
