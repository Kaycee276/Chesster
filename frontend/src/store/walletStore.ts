import { create } from "zustand";
import {
  NETWORK_PASSPHRASE,
  connectWithWalletKit,
  disconnectWalletKit,
  getWalletNetwork,
} from "../services/walletKit";
import { fetchAccountBalances, summarizeBalances, type AccountBalances } from "../services/stellarService";
import { isNetworkMismatch } from "../utils/networkUtils";
import {
  checkAutoConnect,
  clearSession,
  markConnected,
  rememberWalletType,
  subscribeSessionStatus,
  type SessionStatus,
} from "../services/walletService";

export type WalletType = string;

/** How long fetched balances are reused before Horizon is asked again. */
export const BALANCE_TTL_MS = 30_000;

interface WalletState {
  address: string | null;
  isConnected: boolean;
  walletType: WalletType | null;
  /** Network passphrase the wallet is currently set to. */
  walletNetwork: string | null;
  networkMismatch: boolean;
  balances: AccountBalances | null;
  /** Address that `balances`, `balancesError` and `balancesFetchedAt` belong to. */
  balancesAddress: string | null;
  balancesError: boolean;
  balancesLoading: boolean;
  balancesFetchedAt: number | null;
  sessionStatus: SessionStatus;
  connect: () => Promise<void>;
  connectWith: (type: WalletType) => Promise<void>;
  disconnect: () => void;
  checkConnection: () => Promise<void>;
  /** Fetches balances unless the cached ones are younger than the TTL. */
  refreshBalances: (options?: { force?: boolean }) => Promise<void>;
  refreshNetwork: () => Promise<void>;
  /** Re-opens the wallet picker; the current session survives a cancelled pick. */
  switchAccount: () => Promise<void>;
}

function networkState(walletNetwork: string | null) {
  return { walletNetwork, networkMismatch: isNetworkMismatch(walletNetwork, NETWORK_PASSPHRASE) };
}

const NO_BALANCES = {
  balances: null,
  balancesAddress: null,
  balancesError: false,
  balancesLoading: false,
  balancesFetchedAt: null,
};

export const useWalletStore = create<WalletState>((set, get) => {
  let inflight: { address: string; request: Promise<void> } | null = null;

  function applyConnection(connected: { address: string; walletType: string; networkPassphrase: string }) {
    const { address, walletType, networkPassphrase } = connected;
    set({ address, walletType, ...networkState(networkPassphrase), isConnected: true, sessionStatus: "connected" });
  }

  async function establish() {
    const connected = await connectWithWalletKit();
    rememberWalletType(connected.walletType);
    markConnected();
    applyConnection(connected);
  }

  return {
    address: null,
    isConnected: false,
    walletType: null,
    walletNetwork: null,
    networkMismatch: false,
    ...NO_BALANCES,
    sessionStatus: "disconnected",

    connect: establish,

    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    connectWith: async (_type: WalletType) => establish(),

    switchAccount: async () => {
      const previous = get().address;
      const connected = await connectWithWalletKit();
      // Credentials issued to the previous account must not carry over.
      if (connected.address !== previous) clearSession();
      rememberWalletType(connected.walletType);
      markConnected();
      applyConnection(connected);
    },

    disconnect: () => {
      void disconnectWalletKit().catch((error) => console.warn("Wallet disconnect failed:", error));
      clearSession();
      inflight = null;
      set({
        address: null,
        isConnected: false,
        walletType: null,
        ...networkState(null),
        ...NO_BALANCES,
        sessionStatus: "disconnected",
      });
    },

    checkConnection: async () => {
      set({ sessionStatus: "reauthenticating" });
      const connected = await checkAutoConnect();
      if (connected) {
        markConnected();
        applyConnection(connected);
      } else {
        set({ sessionStatus: "disconnected" });
      }
    },

    refreshBalances: ({ force = false } = {}) => {
      const { address, balancesAddress, balancesFetchedAt } = get();
      if (!address) return Promise.resolve();
      if (inflight?.address === address) return inflight.request;
      const fresh =
        balancesAddress === address &&
        balancesFetchedAt !== null &&
        Date.now() - balancesFetchedAt < BALANCE_TTL_MS;
      if (fresh && !force) return Promise.resolve();

      if (balancesAddress !== address) set({ ...NO_BALANCES, balancesAddress: address });
      set({ balancesLoading: true });

      const request = (async () => {
        let result: Partial<WalletState>;
        try {
          result = { balances: summarizeBalances(await fetchAccountBalances(address)), balancesError: false };
        } catch {
          // Keep the last known balances; the flag tells the UI they are stale.
          result = { balancesError: true };
        }
        // The account may have changed while the request was in flight.
        if (get().address !== address) return;
        inflight = null;
        set({ ...result, balancesLoading: false, balancesFetchedAt: Date.now() });
      })();
      inflight = { address, request };
      return request;
    },

    refreshNetwork: async () => {
      const { address } = get();
      if (!address) return;
      try {
        const passphrase = await getWalletNetwork();
        if (passphrase && get().address === address) set(networkState(passphrase));
      } catch {
        // Some wallets cannot report their network; keep the last known value.
      }
    },
  };
});

// Keep the store in sync with silent token refresh outcomes.
subscribeSessionStatus((sessionStatus) => {
  useWalletStore.setState({ sessionStatus });
});
