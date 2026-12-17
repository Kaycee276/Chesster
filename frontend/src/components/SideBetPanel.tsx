import { useCallback, useEffect, useMemo, useState } from "react";
import { Coins, RefreshCw } from "lucide-react";
import {
  buildClaimSideBetTx,
  buildPlaceSideBetTx,
  formatStroops,
  getSideBetStake,
  getSidePool,
  impliedMultiplier,
  mapWalletError,
  NATIVE_TOKEN_CONTRACT,
  signAndSubmitEscrowTx,
  toStroops,
  type SideBetStake,
  type SidePoolSnapshot,
} from "../services/stellarService";
import { useWalletStore } from "../store/walletStore";
import { useToastStore } from "../store/toastStore";

type Side = "white" | "black";

export interface SideBetPanelProps {
  gameCode: string;
  /** Stellar address of the White player (contract `player1`). */
  whiteAddress?: string | null;
  /** Stellar address of the Black player (contract `player2`). */
  blackAddress?: string | null;
  /** Match wager token contract; side bets are placed in the same token. */
  tokenAddress?: string | null;
  /** Server game status; betting is disabled once the match is over. */
  gameStatus?: string | null;
  /** How often to refresh pool odds, in ms. */
  pollIntervalMs?: number;
}

const FINISHED_STATUSES = ["finished", "completed", "cancelled", "aborted"];

function formatMultiplier(value: number | null): string {
  return value === null ? "—" : `${value.toFixed(2)}x`;
}

/**
 * Spectator side-betting market for a live match (Issue #896): shows the
 * White/Black pool split with implied payout multipliers, lets a connected
 * wallet place a bet, and offers a claim once the pool is settled.
 */
export default function SideBetPanel({
  gameCode,
  whiteAddress,
  blackAddress,
  tokenAddress,
  gameStatus,
  pollIntervalMs = 15_000,
}: SideBetPanelProps) {
  const { address, isConnected } = useWalletStore();
  const { addToast } = useToastStore();

  const [pool, setPool] = useState<SidePoolSnapshot | null>(null);
  const [stake, setStake] = useState<SideBetStake | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [side, setSide] = useState<Side>("white");
  const [amount, setAmount] = useState("");
  const [submitting, setSubmitting] = useState<"bet" | "claim" | null>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await getSidePool(gameCode);
      setPool(next);
      setLoadError(null);
      if (address) {
        setStake(await getSideBetStake(gameCode, address).catch(() => null));
      }
    } catch {
      setLoadError("Side-bet pool unavailable");
    }
  }, [gameCode, address]);

  useEffect(() => {
    let active = true;
    const tick = () => { if (active) void refresh(); };
    tick();
    const timer = window.setInterval(tick, pollIntervalMs);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [refresh, pollIntervalMs]);

  const whitePool = pool?.whitePool ?? 0n;
  const blackPool = pool?.blackPool ?? 0n;
  const totalPool = whitePool + blackPool;
  const whiteShare = totalPool > 0n ? Number((whitePool * 10_000n) / totalPool) / 100 : 50;
  const whiteMultiplier = impliedMultiplier(whitePool, blackPool);
  const blackMultiplier = impliedMultiplier(blackPool, whitePool);

  const matchFinished = FINISHED_STATUSES.includes(String(gameStatus ?? "").toLowerCase());
  const settled = pool ? pool.outcome !== "open" : false;
  const bettingOpen = Boolean(pool) && !pool?.bettingClosed && !settled && !matchFinished;
  const hasStake = Boolean(stake && (stake.white > 0n || stake.black > 0n));
  const claimLabel = pool?.outcome === "refund" ? "Claim Refund" : "Claim Payout";
  const canClaim = settled && hasStake && (
    pool?.outcome === "refund" ||
    (pool?.outcome === "white_won" && (stake?.white ?? 0n) > 0n) ||
    (pool?.outcome === "black_won" && (stake?.black ?? 0n) > 0n)
  );

  const chosenPlayer = side === "white" ? whiteAddress : blackAddress;

  const amountError = useMemo(() => {
    if (!amount) return null;
    try {
      toStroops(amount);
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : "Invalid amount";
    }
  }, [amount]);

  const reportError = (error: unknown) => {
    const mapped = mapWalletError(error);
    addToast(mapped.message, mapped.category === "user_rejection" ? "info" : "error");
  };

  const placeBet = async () => {
    if (!address || !chosenPlayer || amountError || !amount) return;
    setSubmitting("bet");
    try {
      const tx = await buildPlaceSideBetTx({
        gameCode,
        bettor: address,
        chosenPlayer,
        token: tokenAddress || NATIVE_TOKEN_CONTRACT,
        amountStroops: toStroops(amount),
      });
      await signAndSubmitEscrowTx(tx, address);
      addToast(`Side bet placed on ${side === "white" ? "White" : "Black"}`, "success");
      setAmount("");
      await refresh();
    } catch (error) {
      reportError(error);
    } finally {
      setSubmitting(null);
    }
  };

  const claim = async () => {
    if (!address) return;
    setSubmitting("claim");
    try {
      const tx = await buildClaimSideBetTx(gameCode, address);
      await signAndSubmitEscrowTx(tx, address);
      addToast(pool?.outcome === "refund" ? "Side bet refunded" : "Side bet payout claimed", "success");
      await refresh();
    } catch (error) {
      reportError(error);
    } finally {
      setSubmitting(null);
    }
  };

  let statusText = "Betting open";
  if (!pool) statusText = loadError ?? "Loading pool…";
  else if (settled) statusText = pool.outcome === "refund" ? "Pool refunded" : `Settled · ${pool.outcome === "white_won" ? "White" : "Black"} won`;
  else if (matchFinished) statusText = "Match finished · awaiting settlement";
  else if (pool.bettingClosed) statusText = "Betting closed";

  return (
    <section
      aria-labelledby="side-bet-heading"
      className="w-full max-w-lg lg:w-64 bg-(--bg-secondary) border border-(--border) rounded-xl p-3 flex flex-col gap-3 text-xs"
    >
      <div className="flex items-center justify-between">
        <h3 id="side-bet-heading" className="flex items-center gap-1 font-bold uppercase tracking-wider text-(--text-tertiary)">
          <Coins size={12} /> Side bets
        </h3>
        <button
          type="button"
          onClick={() => void refresh()}
          aria-label="Refresh side-bet pool"
          className="text-(--text-secondary) hover:text-(--text)"
        >
          <RefreshCw size={12} />
        </button>
      </div>

      <p data-testid="side-bet-status" className="text-(--text-secondary)">{statusText}</p>

      <div>
        <div
          className="flex h-2 w-full overflow-hidden rounded-full bg-(--bg)"
          role="img"
          aria-label={`White pool ${whiteShare.toFixed(0)} percent, Black pool ${(100 - whiteShare).toFixed(0)} percent`}
        >
          <div className="bg-white" style={{ width: `${whiteShare}%` }} />
          <div className="bg-neutral-700" style={{ width: `${100 - whiteShare}%` }} />
        </div>
        <dl className="mt-2 grid grid-cols-2 gap-2 font-mono">
          <div>
            <dt className="text-(--text-tertiary)">White</dt>
            <dd data-testid="white-pool">{formatStroops(whitePool)}</dd>
            <dd data-testid="white-multiplier" className="text-(--accent-primary)">{formatMultiplier(whiteMultiplier)}</dd>
          </div>
          <div className="text-right">
            <dt className="text-(--text-tertiary)">Black</dt>
            <dd data-testid="black-pool">{formatStroops(blackPool)}</dd>
            <dd data-testid="black-multiplier" className="text-(--accent-primary)">{formatMultiplier(blackMultiplier)}</dd>
          </div>
        </dl>
        {pool && pool.feeBps > 0 && (
          <p className="mt-1 text-(--text-tertiary)">Fee {(pool.feeBps / 100).toFixed(2)}% of losing pool</p>
        )}
      </div>

      {hasStake && stake && (
        <p data-testid="my-stake" className="text-(--text-secondary)">
          Your stake: White {formatStroops(stake.white)} · Black {formatStroops(stake.black)}
        </p>
      )}

      {canClaim ? (
        <button
          type="button"
          onClick={() => void claim()}
          disabled={submitting !== null}
          className="rounded-lg bg-(--accent-primary) px-3 py-2 font-semibold text-white disabled:opacity-50"
        >
          {submitting === "claim" ? "Claiming…" : claimLabel}
        </button>
      ) : (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void placeBet();
          }}
        >
          <div role="radiogroup" aria-label="Side to back" className="grid grid-cols-2 gap-1">
            {(["white", "black"] as const).map((option) => (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={side === option}
                disabled={!bettingOpen}
                onClick={() => setSide(option)}
                className={`rounded-md border px-2 py-1 capitalize ${
                  side === option ? "border-(--accent-primary) text-(--text)" : "border-(--border) text-(--text-secondary)"
                } disabled:opacity-50`}
              >
                {option}
              </button>
            ))}
          </div>
          <label className="flex flex-col gap-1">
            <span className="text-(--text-tertiary)">Amount</span>
            <input
              type="text"
              inputMode="decimal"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              disabled={!bettingOpen}
              placeholder="0.0"
              aria-invalid={Boolean(amountError)}
              aria-describedby={amountError ? "side-bet-amount-error" : undefined}
              className="rounded border border-(--border) bg-(--bg) px-2 py-1 font-mono disabled:opacity-50"
            />
          </label>
          {amountError && (
            <p id="side-bet-amount-error" role="alert" className="text-red-400">{amountError}</p>
          )}
          <button
            type="submit"
            disabled={
              !bettingOpen || !isConnected || !address || !chosenPlayer ||
              !amount || Boolean(amountError) || submitting !== null
            }
            className="rounded-lg bg-(--accent-primary) px-3 py-2 font-semibold text-white disabled:opacity-50"
          >
            {submitting === "bet"
              ? "Placing bet…"
              : !isConnected || !address
                ? "Connect wallet to bet"
                : `Bet on ${side === "white" ? "White" : "Black"}`}
          </button>
        </form>
      )}
    </section>
  );
}
