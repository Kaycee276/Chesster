import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Clock, RefreshCw, Swords, Wallet } from "lucide-react";
import { api } from "../api/gameApi";
import {
  socketService,
  type LobbyChallengeMatched,
  type LobbyChallengeRemoved,
  type OpenChallenge,
} from "../api/socket";
import { fetchPlayerProfile } from "../api/profileApi";
import { fetchAccountBalances } from "../services/stellarService";
import { useGameStore } from "../store/gameStore";
import { useToastStore } from "../store/toastStore";
import { getTimeCategory, type TimeCategory } from "../utils/timeControl";
import { shortenAddress } from "../utils/profileStats";
import ConfirmModal from "./ConfirmModal";

type WagerFilter = "all" | "free" | "wagered";
type TimeFilter = "all" | TimeCategory;

interface OpenChallengesTableProps {
  currentPlayerAddress?: string | null;
  onJoin: (challenge: OpenChallenge) => Promise<void> | void;
  disabled?: boolean;
}

interface BalanceState {
  loading: boolean;
  balance: number | null;
  error?: string;
}

const VARIANTS = [
  { value: "all", label: "All variants" },
  { value: "standard", label: "Standard" },
  { value: "chess960", label: "Chess960" },
  { value: "king_of_the_hill", label: "King of the Hill" },
  { value: "three_check", label: "Three Check" },
  { value: "blindfold", label: "Blindfold" },
] as const;

const TIME_FILTERS: TimeFilter[] = ["all", "Bullet", "Blitz", "Rapid", "Classical"];
const WAGER_FILTERS: { value: WagerFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "free", label: "Free" },
  { value: "wagered", label: "Wagered" },
];

const VARIANT_LABELS: Record<string, string> = {
  standard: "Standard",
  chess: "Standard",
  chess960: "Chess960",
  king_of_the_hill: "King of the Hill",
  three_check: "Three Check",
  blindfold: "Blindfold",
  fog_of_war: "Fog of War",
};

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function toStringValue(value: unknown, fallback = ""): string {
  return typeof value === "string" && value.trim() ? value : fallback;
}

function toNumberValue(value: unknown, fallback = 0): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function normalizeChallenge(raw: unknown): OpenChallenge | null {
  const data = asRecord(raw);
  const gameCode = toStringValue(data.gameCode ?? data.game_code).toUpperCase();
  if (!gameCode) return null;

  const tokenAddress = toStringValue(data.tokenAddress ?? data.token_address) || null;
  const variant = toStringValue(data.variant ?? data.game_type, "standard");
  return {
    gameCode,
    creatorAddress: toStringValue(
      data.creatorAddress ?? data.creator_address ?? data.player_white_address,
    ),
    creatorUsername: toStringValue(data.creatorUsername ?? data.creator_username) || null,
    creatorElo: toNumberValue(data.creatorElo ?? data.creator_elo ?? data.elo_rating, 1200),
    timeControlSeconds: toNumberValue(data.timeControlSeconds ?? data.time_control_seconds, 600),
    timeIncrementSeconds: toNumberValue(
      data.timeIncrementSeconds ?? data.time_increment_seconds,
      0,
    ),
    variant: variant === "chess" ? "standard" : variant,
    wagerAmount: toNumberValue(data.wagerAmount ?? data.wager_amount, 0),
    tokenSymbol:
      toStringValue(data.tokenSymbol ?? data.token_symbol) ||
      (tokenAddress?.toLowerCase().includes("usdc") ? "USDC" : "XLM"),
    tokenAddress,
    createdAt:
      toStringValue(data.createdAt ?? data.created_at) || new Date().toISOString(),
  };
}

function errorStatus(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const candidate = error as { status?: number; httpStatus?: number; statusCode?: number };
  return candidate.status ?? candidate.httpStatus ?? candidate.statusCode;
}

function formatAmount(amount: number): string {
  if (!Number.isFinite(amount)) return "0";
  return Number.isInteger(amount) ? String(amount) : amount.toFixed(2).replace(/\.0+$/, "");
}

function formatTimeControl(seconds: number, increment: number): string {
  const safeSeconds = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(safeSeconds / 60);
  const remainder = safeSeconds % 60;
  const base = remainder ? `${minutes}:${String(remainder).padStart(2, "0")}` : `${minutes}`;
  return `${base}+${Math.max(0, increment)}`;
}

function formatAge(createdAt: string, now: number): string {
  const created = Date.parse(createdAt);
  if (!Number.isFinite(created)) return "just now";
  const seconds = Math.max(0, Math.floor((now - created) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function eventGameCode(event: unknown): string | null {
  const data = asRecord(event);
  const code = toStringValue(data.gameCode ?? data.game_code);
  return code ? code.toUpperCase() : null;
}

export default function OpenChallengesTable({
  currentPlayerAddress,
  onJoin,
  disabled = false,
}: OpenChallengesTableProps) {
  const [challenges, setChallenges] = useState<OpenChallenge[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [wagerFilter, setWagerFilter] = useState<WagerFilter>("all");
  const [timeFilter, setTimeFilter] = useState<TimeFilter>("all");
  const [variantFilter, setVariantFilter] = useState("all");
  const [eloRange, setEloRange] = useState(200);
  const [currentPlayerElo, setCurrentPlayerElo] = useState(1200);
  const [now, setNow] = useState(() => Date.now());
  const [selectedChallenge, setSelectedChallenge] = useState<OpenChallenge | null>(null);
  const [balanceState, setBalanceState] = useState<BalanceState>({
    loading: false,
    balance: null,
  });
  const [busyCode, setBusyCode] = useState<string | null>(null);

  const socketStatus = useGameStore((state) => state.socketStatus);
  const addToast = useToastStore((state) => state.addToast);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadChallenges = useCallback(async (showSpinner = false) => {
    if (showSpinner) setRefreshing(true);
    try {
      const response = await api.getPendingGames();
      if (response?.success && Array.isArray(response.data)) {
        const normalized = response.data
          .map(normalizeChallenge)
          .filter((challenge: OpenChallenge | null): challenge is OpenChallenge =>
            challenge !== null,
          );
        setChallenges(normalized);
      }
    } catch {
      // Polling/socket updates continue; a transient read failure should not
      // replace the lobby with an error screen.
    } finally {
      setLoading(false);
      if (showSpinner) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    api
      .getPendingGames()
      .then((response) => {
        if (!active || !response?.success || !Array.isArray(response.data)) return;
        setChallenges(
          response.data
            .map(normalizeChallenge)
            .filter((challenge: OpenChallenge | null): challenge is OpenChallenge =>
              challenge !== null,
            ),
        );
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!currentPlayerAddress) return;
    let cancelled = false;
    fetchPlayerProfile(currentPlayerAddress)
      .then((profile) => {
        if (!cancelled && profile.rating && Number.isFinite(profile.rating)) {
          setCurrentPlayerElo(profile.rating);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [currentPlayerAddress]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (socketStatus === "connected") return;
    const timer = setInterval(() => void loadChallenges(), 12000);
    return () => clearInterval(timer);
  }, [loadChallenges, socketStatus]);

  useEffect(() => {
    let active = true;
    socketService.connect();
    socketService.joinLobbyFeed();

    const removeByCode = (code: string | null) => {
      if (!active || !code) return;
      setChallenges((previous) => previous.filter((challenge) => challenge.gameCode !== code));
    };

    const handleCreated = (raw: OpenChallenge) => {
      if (!active) return;
      const challenge = normalizeChallenge(raw);
      if (!challenge) return;
      setChallenges((previous) => [
        challenge,
        ...previous.filter((item) => item.gameCode !== challenge.gameCode),
      ]);

      // The lightweight socket event may omit display details. Refresh once
      // shortly afterwards so the row receives the creator name/rating.
      const record = asRecord(raw);
      if (record.creatorUsername === undefined && record.creator_username === undefined) {
        if (refreshTimer.current) clearTimeout(refreshTimer.current);
        refreshTimer.current = setTimeout(() => void loadChallenges(), 750);
      }
    };

    const handleRemoved = (event: LobbyChallengeRemoved) => removeByCode(eventGameCode(event));
    const handleMatched = (event: LobbyChallengeMatched) => removeByCode(eventGameCode(event));
    const handleReconnect = () => {
      socketService.joinLobbyFeed();
      void loadChallenges();
    };

    socketService.onChallengeCreated(handleCreated);
    socketService.onChallengeRemoved(handleRemoved);
    socketService.onChallengeMatched(handleMatched);
    socketService.onLobbyConnect(handleReconnect);

    return () => {
      active = false;
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
      socketService.leaveLobbyFeed();
      socketService.offChallengeCreated(handleCreated);
      socketService.offChallengeRemoved(handleRemoved);
      socketService.offChallengeMatched(handleMatched);
      socketService.offLobbyConnect(handleReconnect);
    };
  }, [loadChallenges]);

  useEffect(() => {
    if (!selectedChallenge || !currentPlayerAddress || selectedChallenge.wagerAmount <= 0) return;
    let cancelled = false;
    const symbol = selectedChallenge.tokenSymbol || "XLM";
    fetchAccountBalances(currentPlayerAddress)
      .then((balances) => {
        if (cancelled) return;
        const matching = balances.find(
          (balance) => balance.assetCode.toUpperCase() === symbol.toUpperCase(),
        );
        const balance = matching ? Number.parseFloat(matching.balance) : null;
        setBalanceState({
          loading: false,
          balance: balance !== null && Number.isFinite(balance) ? balance : null,
          error: matching ? undefined : `No ${symbol} balance found`,
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setBalanceState({
          loading: false,
          balance: null,
          error: error instanceof Error ? error.message : "Unable to verify balance",
        });
      });
    return () => {
      cancelled = true;
    };
  }, [currentPlayerAddress, selectedChallenge]);

  const filteredChallenges = useMemo(() => {
    return challenges.filter((challenge) => {
      if (wagerFilter === "free" && challenge.wagerAmount > 0) return false;
      if (wagerFilter === "wagered" && challenge.wagerAmount <= 0) return false;

      if (timeFilter !== "all") {
        const category = getTimeCategory(
          challenge.timeControlSeconds / 60,
          challenge.timeIncrementSeconds,
        );
        if (category !== timeFilter) return false;
      }

      if (variantFilter !== "all" && challenge.variant !== variantFilter) return false;
      if (Math.abs(challenge.creatorElo - currentPlayerElo) > eloRange) return false;
      return true;
    });
  }, [challenges, currentPlayerElo, eloRange, timeFilter, variantFilter, wagerFilter]);

  const openWageredChallenge = (challenge: OpenChallenge) => {
    setBalanceState({ loading: true, balance: null });
    setSelectedChallenge(challenge);
  };

  const joinChallenge = async (challenge: OpenChallenge) => {
    setBusyCode(challenge.gameCode);
    try {
      await onJoin(challenge);
      setChallenges((previous) =>
        previous.filter((item) => item.gameCode !== challenge.gameCode),
      );
      setSelectedChallenge(null);
    } catch (error: unknown) {
      if (errorStatus(error) === 409) {
        setChallenges((previous) =>
          previous.filter((item) => item.gameCode !== challenge.gameCode),
        );
        setSelectedChallenge(null);
        addToast("This challenge was already taken", "info");
      } else {
        const message = error instanceof Error ? error.message : "Failed to join challenge";
        if (!(error as { toastShown?: boolean } | null)?.toastShown) {
          addToast(message, "error");
        }
      }
    } finally {
      setBusyCode(null);
    }
  };

  const handleJoinClick = (challenge: OpenChallenge) => {
    if (!currentPlayerAddress || challenge.creatorAddress === currentPlayerAddress) return;
    if (challenge.wagerAmount > 0) {
      openWageredChallenge(challenge);
      return;
    }
    void joinChallenge(challenge);
  };

  const handleCancel = async (challenge: OpenChallenge) => {
    if (!currentPlayerAddress) return;
    setBusyCode(challenge.gameCode);
    try {
      const response = await api.cancelGame(challenge.gameCode, currentPlayerAddress);
      if (!response.success) {
        const error = new Error(response.error || "Failed to cancel challenge") as Error & {
          status?: number;
        };
        error.status = response.httpStatus;
        throw error;
      }
      setChallenges((previous) =>
        previous.filter((item) => item.gameCode !== challenge.gameCode),
      );
      addToast("Challenge cancelled", "success");
    } catch (error: unknown) {
      if (errorStatus(error) === 409) {
        setChallenges((previous) =>
          previous.filter((item) => item.gameCode !== challenge.gameCode),
        );
        addToast("Challenge is no longer open", "info");
      } else {
        const message = error instanceof Error ? error.message : "Failed to cancel challenge";
        addToast(message, "error");
      }
    } finally {
      setBusyCode(null);
    }
  };

  const selectedSymbol = selectedChallenge?.tokenSymbol || "XLM";
  const selectedWager = selectedChallenge?.wagerAmount ?? 0;
  const insufficientBalance =
    balanceState.balance !== null && balanceState.balance < selectedWager;
  const balanceSummary = balanceState.loading
    ? "Checking your wallet balance…"
    : balanceState.balance !== null
      ? `Your ${selectedSymbol} balance: ${formatAmount(balanceState.balance)} ${selectedSymbol}.`
      : `${balanceState.error || "Wallet balance unavailable"}.`;

  return (
    <section className="flex flex-col gap-3" aria-label="Open challenges">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-bold uppercase tracking-widest text-(--text-secondary)">
            Open Challenges
          </h2>
          <p className="text-[11px] text-(--text-tertiary)">
            Live seeks from players looking for a game. Your Elo: {Math.round(currentPlayerElo)}.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-semibold ${
              socketStatus === "connected"
                ? "bg-green-500/15 text-green-400"
                : "bg-(--bg-tertiary) text-(--text-tertiary)"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                socketStatus === "connected" ? "bg-green-400" : "bg-(--text-tertiary)"
              }`}
            />
            {socketStatus === "connected" ? "Live" : "Polling"}
          </span>
          <button
            type="button"
            onClick={() => void loadChallenges(true)}
            disabled={refreshing}
            aria-label="Refresh open challenges"
            className="inline-flex items-center gap-1.5 rounded-lg border border-(--border) bg-(--bg) px-2.5 py-1.5 text-xs font-semibold text-(--text-secondary) hover:text-(--text) disabled:opacity-40"
          >
            <RefreshCw size={12} className={refreshing ? "animate-spin" : ""} />
            Refresh
          </button>
        </div>
      </div>

      <div className="flex flex-col gap-2.5 rounded-xl border border-(--border) bg-(--bg) p-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-(--text-tertiary)">
            Wager
          </span>
          {WAGER_FILTERS.map((option) => {
            const active = wagerFilter === option.value;
            return (
              <button
                key={option.value}
                type="button"
                aria-label={`Wager filter: ${option.label}`}
                aria-pressed={active}
                onClick={() => setWagerFilter(option.value)}
                className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                  active
                    ? "border-(--accent-primary) bg-(--accent-dark) text-white"
                    : "border-(--border) bg-(--bg-secondary) text-(--text-secondary) hover:text-(--text)"
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-(--text-tertiary)">
            Time
          </span>
          {TIME_FILTERS.map((option) => {
            const active = timeFilter === option;
            const label = option === "all" ? "All" : option;
            return (
              <button
                key={option}
                type="button"
                aria-label={`Time control filter: ${label}`}
                aria-pressed={active}
                onClick={() => setTimeFilter(option)}
                className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                  active
                    ? "border-(--accent-primary) bg-(--accent-dark) text-white"
                    : "border-(--border) bg-(--bg-secondary) text-(--text-secondary) hover:text-(--text)"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:gap-4">
          <label className="flex min-w-40 flex-1 flex-col gap-1 text-[10px] font-semibold uppercase tracking-wider text-(--text-tertiary)">
            Variant
            <div className="relative">
              <select
                aria-label="Filter by variant"
                value={variantFilter}
                onChange={(event) => setVariantFilter(event.target.value)}
                className="w-full appearance-none rounded-lg border border-(--border) bg-(--bg-secondary) py-2 pl-3 pr-8 text-xs font-medium normal-case tracking-normal text-(--text) outline-none focus:ring-2 focus:ring-(--accent-primary)"
              >
                {VARIANTS.map((variant) => (
                  <option key={variant.value} value={variant.value}>
                    {variant.label}
                  </option>
                ))}
              </select>
              <ChevronDown
                size={14}
                className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-(--text-tertiary)"
              />
            </div>
          </label>

          <label className="flex min-w-56 flex-1 flex-col gap-1 text-[10px] font-semibold uppercase tracking-wider text-(--text-tertiary)">
            <span className="flex items-center justify-between gap-2">
              <span>Elo range</span>
              <span className="font-mono normal-case tracking-normal text-(--accent-primary)">
                ±{eloRange}
              </span>
            </span>
            <input
              type="range"
              aria-label="Elo range"
              min={50}
              max={1000}
              step={50}
              value={eloRange}
              onChange={(event) => setEloRange(Number(event.target.value))}
              className="accent-(--accent-primary)"
            />
          </label>
        </div>
      </div>

      <div
        role="table"
        aria-label="Open challenge list"
        className="overflow-hidden rounded-xl border border-(--border) bg-(--bg-secondary)"
      >
        <div
          role="row"
          className="hidden gap-3 border-b border-(--border) bg-(--bg) px-4 py-2 text-[10px] font-semibold uppercase tracking-wider text-(--text-tertiary) md:grid md:grid-cols-[minmax(0,1.5fr)_5rem_5rem_minmax(0,1fr)_5.5rem_4rem_7.5rem]"
        >
          <span role="columnheader">Player</span>
          <span role="columnheader">Elo</span>
          <span role="columnheader">Time</span>
          <span role="columnheader">Variant</span>
          <span role="columnheader">Wager</span>
          <span role="columnheader">Age</span>
          <span role="columnheader" className="text-right">
            Action
          </span>
        </div>

        {loading ? (
          <div className="flex items-center justify-center gap-2 p-8 text-xs text-(--text-tertiary)">
            <RefreshCw size={14} className="animate-spin" /> Loading challenges…
          </div>
        ) : filteredChallenges.length === 0 ? (
          <div className="flex flex-col items-center gap-2 p-8 text-center">
            <Swords size={22} className="text-(--text-tertiary)" />
            <p className="text-sm font-semibold">No open challenges match these filters</p>
            <p className="text-xs text-(--text-tertiary)">
              Widen your Elo range or create a new game.
            </p>
          </div>
        ) : (
          <div role="rowgroup" className="divide-y divide-(--border)/60">
            {filteredChallenges.map((challenge) => {
              const isOwn = Boolean(
                currentPlayerAddress &&
                  challenge.creatorAddress.toUpperCase() === currentPlayerAddress.toUpperCase(),
              );
              const isBusy = busyCode === challenge.gameCode;
              const displayName =
                challenge.creatorUsername || shortenAddress(challenge.creatorAddress);
              const timeCategory = getTimeCategory(
                challenge.timeControlSeconds / 60,
                challenge.timeIncrementSeconds,
              );

              return (
                <div
                  key={challenge.gameCode}
                  role="row"
                  data-testid={`challenge-row-${challenge.gameCode}`}
                  data-own={isOwn ? "true" : undefined}
                  className={`grid grid-cols-1 gap-2 px-3 py-3 text-xs transition-colors md:grid-cols-[minmax(0,1.5fr)_5rem_5rem_minmax(0,1fr)_5.5rem_4rem_7.5rem] md:items-center md:gap-3 md:px-4 ${
                    isOwn ? "bg-(--accent-dark)/10 md:border-l-2 md:border-l-(--accent-primary)" : ""
                  }`}
                >
                  <div role="cell" className="flex min-w-0 items-center gap-2">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-(--bg) text-sm">
                      {isOwn ? "♔" : "♞"}
                    </div>
                    <div className="flex min-w-0 flex-col">
                      <span className="flex items-center gap-1.5 truncate font-semibold">
                        {displayName}
                        {isOwn && (
                          <span className="rounded-full bg-(--accent-primary)/20 px-1.5 py-0.5 text-[9px] font-bold uppercase text-(--accent-primary)">
                            You
                          </span>
                        )}
                      </span>
                      <span className="font-mono text-[10px] text-(--text-tertiary)">
                        {challenge.gameCode}
                      </span>
                    </div>
                  </div>

                  <div role="cell" className="flex items-center justify-between md:block">
                    <span className="text-[10px] uppercase text-(--text-tertiary) md:hidden">
                      Elo
                    </span>
                    <span className="font-mono font-semibold">{Math.round(challenge.creatorElo)}</span>
                  </div>

                  <div role="cell" className="flex items-center justify-between md:block">
                    <span className="text-[10px] uppercase text-(--text-tertiary) md:hidden">
                      Time
                    </span>
                    <span className="inline-flex items-center gap-1 font-mono">
                      <Clock size={11} className="text-(--text-tertiary)" />
                      {formatTimeControl(
                        challenge.timeControlSeconds,
                        challenge.timeIncrementSeconds,
                      )}
                    </span>
                    <span className="ml-1 text-[9px] text-(--text-tertiary)">{timeCategory}</span>
                  </div>

                  <div role="cell" className="flex items-center justify-between gap-2 md:block">
                    <span className="text-[10px] uppercase text-(--text-tertiary) md:hidden">
                      Variant
                    </span>
                    <span className="inline-flex rounded-md bg-(--bg-tertiary) px-2 py-0.5 text-[10px] font-semibold">
                      {VARIANT_LABELS[challenge.variant] || challenge.variant}
                    </span>
                  </div>

                  <div role="cell" className="flex items-center justify-between md:block">
                    <span className="text-[10px] uppercase text-(--text-tertiary) md:hidden">
                      Wager
                    </span>
                    <span
                      className={
                        challenge.wagerAmount > 0
                          ? "inline-flex items-center gap-1 font-mono font-semibold text-yellow-400"
                          : "text-(--text-tertiary)"
                      }
                    >
                      {challenge.wagerAmount > 0 ? (
                        <>
                          <Wallet size={10} />
                          {formatAmount(challenge.wagerAmount)} {challenge.tokenSymbol || "XLM"}
                        </>
                      ) : (
                        "Free"
                      )}
                    </span>
                  </div>

                  <div role="cell" className="flex items-center justify-between md:block">
                    <span className="text-[10px] uppercase text-(--text-tertiary) md:hidden">
                      Age
                    </span>
                    <time
                      dateTime={challenge.createdAt}
                      title={`Auto-cancels one hour after creation (${challenge.createdAt})`}
                      className="font-mono text-(--text-tertiary)"
                    >
                      {formatAge(challenge.createdAt, now)}
                    </time>
                  </div>

                  <div role="cell" className="flex justify-end">
                    {isOwn ? (
                      <button
                        type="button"
                        onClick={() => void handleCancel(challenge)}
                        disabled={isBusy || disabled}
                        aria-label={`Cancel challenge ${challenge.gameCode}`}
                        className="w-full rounded-lg border border-red-400/40 bg-red-500/10 px-3 py-1.5 text-xs font-semibold text-red-300 hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-40 md:w-auto"
                      >
                        {isBusy ? "Cancelling…" : "Cancel Challenge"}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleJoinClick(challenge)}
                        disabled={isBusy || disabled || !currentPlayerAddress}
                        aria-label={`Join challenge ${challenge.gameCode}`}
                        title={
                          currentPlayerAddress
                            ? "Join this challenge"
                            : "Connect your wallet to join"
                        }
                        className="w-full rounded-lg bg-(--accent-dark) px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-(--accent-primary) disabled:cursor-not-allowed disabled:opacity-40 md:w-auto"
                      >
                        {isBusy ? "Joining…" : "Join"}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <p className="text-[10px] text-(--text-tertiary)">
        Open challenges expire after one hour and refund any locked wager automatically.
      </p>

      {selectedChallenge && (
        <ConfirmModal
          title="Confirm wager"
          message={`Joining ${selectedChallenge.creatorUsername || shortenAddress(selectedChallenge.creatorAddress)} locks exactly ${formatAmount(selectedWager)} ${selectedSymbol} in escrow. ${balanceSummary}`}
          confirmLabel={
            insufficientBalance
              ? "Insufficient balance"
              : busyCode
                ? "Joining…"
                : `Lock ${formatAmount(selectedWager)} ${selectedSymbol} & Join`
          }
          confirmDisabled={
            insufficientBalance || balanceState.loading || Boolean(busyCode) || disabled
          }
          onConfirm={() => void joinChallenge(selectedChallenge)}
          onCancel={() => {
            if (!busyCode) setSelectedChallenge(null);
          }}
        />
      )}
    </section>
  );
}
