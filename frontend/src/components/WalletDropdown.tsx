import { useState, useRef, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { useWalletStore } from "../store/walletStore";
import { useGameStore } from "../store/gameStore";
import { useToastStore } from "../store/toastStore";
import {
  AlertTriangle,
  ArrowLeftRight,
  ChevronDown,
  LogOut,
  RefreshCw,
  UserRound,
  Wallet,
  Gift,
} from "lucide-react";
import { Link } from "react-router-dom";
import { NETWORK_PASSPHRASE } from "../services/walletKit";
import { describeNetwork } from "../utils/networkUtils";
import { Networks } from "@stellar/stellar-sdk";
import type { SessionStatus } from "../services/walletService";

const STATUS_LABEL: Record<SessionStatus, string> = {
  connected: "Connected",
  reauthenticating: "Re-authenticating",
  disconnected: "Disconnected",
};

const STATUS_DOT: Record<SessionStatus, string> = {
  connected: "bg-green-400",
  reauthenticating: "bg-yellow-400 animate-pulse",
  disconnected: "bg-red-400",
};

// How often the wallet is checked; balances are only re-fetched once the cache TTL passes.
const WALLET_POLL_MS = 5000;

const formatBalance = (value: string) => Number(value).toFixed(2);

export default function WalletDropdown() {
  const {
    address,
    walletType,
    walletNetwork,
    networkMismatch,
    balances: cachedBalances,
    balancesAddress,
    balancesError,
    balancesLoading,
    sessionStatus,
    connectWith,
    switchAccount,
    disconnect,
    refreshBalances,
    refreshNetwork,
  } = useWalletStore();
  const isStreamerMode = useGameStore((s) => s.isStreamerMode);
  const { addToast } = useToastStore();
  const navigate = useNavigate();
  const [isOpen, setIsOpen] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!address) return;
    const poll = () => {
      void refreshBalances();
      void refreshNetwork();
    };
    poll();
    const interval = setInterval(poll, WALLET_POLL_MS);
    return () => clearInterval(interval);
  }, [address, refreshBalances, refreshNetwork]);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const handleConnect = async () => {
    setConnecting(true);
    try {
      await connectWith("stellar-wallets-kit");
      setIsOpen(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      addToast(`Failed to connect wallet: ${msg}`, "error");
    } finally {
      setConnecting(false);
    }
  };

  const handleSwitchAccount = async () => {
    setIsOpen(false);
    try {
      await switchAccount();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      addToast(`Failed to switch account: ${msg}`, "error");
    }
  };

  const shortenAddr = (addr: string) => `${addr.slice(0, 4)}…${addr.slice(-4)}`;
  const balances = balancesAddress === address ? cachedBalances : null;
  const xlm = balances ? (balances.unfunded ? "0" : formatBalance(balances.xlm)) : "—";
  const usdc = balances?.usdc ? formatBalance(balances.usdc) : null;
  const displayBalance = isStreamerMode ? "•••• XLM" : `${xlm} XLM`;
  const usdcLabel = isStreamerMode
    ? "•••• USDC"
    : usdc !== null
      ? `${usdc} USDC`
      : balances
        ? "No USDC trustline"
        : "— USDC";
  const showFriendbot = Boolean(balances?.unfunded) && NETWORK_PASSPHRASE === Networks.TESTNET;
  const displayAddress = isStreamerMode ? "••••••••" : address ? shortenAddr(address) : "";

  // Not connected — show wallet picker button
  if (!address) {
    return (
      <div className="relative" ref={dropdownRef}>
        <button
          onClick={handleConnect}
          disabled={connecting}
          aria-label={connecting ? "Connecting wallet" : "Connect wallet"}
          className="flex items-center gap-1.5 sm:gap-2 text-xs sm:text-sm bg-(--bg-secondary) hover:bg-(--bg-tertiary) px-2.5 sm:px-3 py-1.5 rounded-lg border border-(--border) transition-colors shrink-0"
        >
          <Wallet size={14} className="shrink-0" />
          <span>
            <span className="hidden xs:inline">{connecting ? "Connecting…" : "Connect "}</span>Wallet
          </span>
        </button>
      </div>
    );
  }

  // Connected — show address + disconnect
  return (
    <div className="relative shrink-0" ref={dropdownRef}>
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-center gap-1.5 sm:gap-2 text-xs sm:text-sm font-mono bg-(--bg-secondary) hover:bg-(--bg-tertiary) px-2.5 sm:px-3 py-1.5 rounded-lg border border-(--border) transition-colors shrink-0"
      >
        {walletType && (
          <span className="hidden md:inline text-[10px] text-(--text-tertiary) font-sans capitalize">
            {walletType}
          </span>
        )}
        <span className="hidden sm:inline text-xs text-(--text-secondary)">{displayBalance}</span>
        <span
          data-testid="session-status"
          data-status={sessionStatus}
          title={STATUS_LABEL[sessionStatus]}
          aria-label={STATUS_LABEL[sessionStatus]}
          className={`inline-block w-2 h-2 rounded-full shrink-0 ${STATUS_DOT[sessionStatus]}`}
        />
        <span>{displayAddress}</span>
        {networkMismatch && (
          <AlertTriangle size={14} className="shrink-0 text-amber-400" aria-label="Wrong wallet network" />
        )}
        <ChevronDown
          size={14}
          className={`shrink-0 transition-transform ${isOpen ? "rotate-180" : ""}`}
        />
      </button>

      {isOpen && (
        <div className="absolute right-0 mt-2 w-64 bg-(--bg-secondary) border border-(--border) rounded-xl shadow-xl overflow-hidden z-50">
          {networkMismatch && (
            <div role="alert" className="flex gap-2 px-3 py-2 text-xs text-amber-300 bg-amber-500/10 border-b border-(--border)">
              <AlertTriangle size={14} className="shrink-0 mt-0.5" />
              <span>
                Your wallet is on {describeNetwork(walletNetwork)}. Switch it to{" "}
                {describeNetwork(NETWORK_PASSPHRASE)} before making a wager.
              </span>
            </div>
          )}
          <div className="p-3 flex flex-col gap-2 border-b border-(--border)">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-mono px-2 py-1 rounded-full bg-(--bg-tertiary)">{displayBalance}</span>
              <span className="text-xs font-mono px-2 py-1 rounded-full bg-(--bg-tertiary)">{usdcLabel}</span>
              <button
                onClick={() => void refreshBalances({ force: true })}
                disabled={balancesLoading}
                aria-label="Refresh balances"
                className="ml-auto p-1 text-(--text-secondary) hover:text-(--text) disabled:opacity-50"
              >
                <RefreshCw size={14} className={balancesLoading ? "animate-spin" : ""} />
              </button>
            </div>
            {balancesError && (
              <p className="text-xs text-red-400">
                {balances ? "Could not refresh balances." : "Could not load balances."}
              </p>
            )}
            {showFriendbot && (
              <p className="text-xs text-(--text-secondary)">
                This account is not funded yet.{" "}
                {!isStreamerMode && (
                  <a
                    href={`https://friendbot.stellar.org/?addr=${encodeURIComponent(address)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="underline hover:no-underline"
                  >
                    Fund it with Friendbot
                  </a>
                )}
              </p>
            )}
          </div>
          <div className="p-2 flex flex-col gap-1">
            <Link
              to={`/profile/${encodeURIComponent(address)}`}
              onClick={() => setIsOpen(false)}
              className="flex items-center gap-2 w-full px-3 py-2 text-sm text-(--text-secondary) hover:text-(--text) hover:bg-(--bg-tertiary) rounded-lg transition-colors text-left"
            >
              <UserRound size={14} />
              My Profile
            </Link>
            <button
              onClick={() => {
                navigate("/referrals");
                setIsOpen(false);
              }}
              className="flex items-center gap-2 w-full px-3 py-2 text-sm text-(--text-secondary) hover:text-(--text) hover:bg-(--bg-tertiary) rounded-lg transition-colors text-left"
            >
              <Gift size={14} />
              Referrals
            </button>
            <button
              onClick={() => void handleSwitchAccount()}
              className="flex items-center gap-2 w-full px-3 py-2 text-sm text-(--text-secondary) hover:text-(--text) hover:bg-(--bg-tertiary) rounded-lg transition-colors text-left"
            >
              <ArrowLeftRight size={14} />
              Change Account
            </button>
            <button
              onClick={() => {
                disconnect();
                setIsOpen(false);
              }}
              className="flex items-center gap-2 w-full px-3 py-2 text-sm text-red-400 hover:text-red-300 hover:bg-red-500/10 rounded-lg transition-colors text-left"
            >
              <LogOut size={14} />
              Disconnect
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
