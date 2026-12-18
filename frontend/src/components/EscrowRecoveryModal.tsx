import { useCallback, useEffect, useState } from "react";
import { api } from "../api/gameApi";
import { useToastStore } from "../store/toastStore";
import {
  cancelExpiredMatch,
  claimEmergencyRefund,
  raiseDispute,
} from "../services/stellarService";
import {
  computeRecoveryState,
  formatCountdown,
  normalizeDispute,
  type EscrowDisputeSnapshot,
  type EscrowMatchSnapshot,
} from "../utils/escrowRecovery";

/** How often the on-chain match/dispute status is re-fetched. */
export const ESCROW_POLL_INTERVAL_MS = 15_000;

interface EscrowRecoveryModalProps {
  gameCode: string;
  /** Connected wallet public key; null when no wallet is connected. */
  playerAddress: string | null;
  onClose: () => void;
}

type PendingAction = "cancel" | "dispute" | "refund" | null;

/**
 * Non-custodial escrow recovery (#899): shows live unlock countdowns and lets
 * a player raise a dispute, claim the 72h emergency refund, or (as creator)
 * cancel an unjoined match, each as a wallet-signed Soroban transaction.
 */
export default function EscrowRecoveryModal({
  gameCode,
  playerAddress,
  onClose,
}: EscrowRecoveryModalProps) {
  const addToast = useToastStore((s) => s.addToast);
  const [match, setMatch] = useState<EscrowMatchSnapshot | null>(null);
  const [dispute, setDispute] = useState<EscrowDisputeSnapshot | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [pending, setPending] = useState<PendingAction>(null);

  const refresh = useCallback(async () => {
    try {
      const [matchJson, disputeJson] = await Promise.all([
        api.getEscrowMatch(gameCode),
        api.getEscrowDispute(gameCode),
      ]);
      if (!matchJson?.success) throw new Error(matchJson?.error || "Escrow status unavailable");
      setMatch(matchJson.data as EscrowMatchSnapshot);
      // 404 (no dispute) arrives as success:false.
      setDispute(disputeJson?.success ? normalizeDispute(disputeJson.data) : { disputed: false });
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Escrow status unavailable");
    }
  }, [gameCode]);

  // Poll the contract state, and tick the clock once per second for countdowns.
  useEffect(() => {
    const first = setTimeout(() => void refresh(), 0);
    const poll = setInterval(() => void refresh(), ESCROW_POLL_INTERVAL_MS);
    const tick = setInterval(() => setNowMs(Date.now()), 1000);
    return () => {
      clearTimeout(first);
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [refresh]);

  const state = match ? computeRecoveryState(match, dispute, playerAddress, nowMs) : null;

  const run = async (
    action: Exclude<PendingAction, null>,
    fn: (gameCode: string, address: string) => Promise<string>,
    successMessage: string
  ) => {
    if (!playerAddress) {
      addToast("Connect your wallet to continue", "error");
      return;
    }
    setPending(action);
    try {
      await fn(gameCode, playerAddress);
      addToast(successMessage, "success");
      await refresh();
    } catch {
      // stellarService already surfaced a toast for the failure.
    } finally {
      setPending(null);
    }
  };

  const countdownRow = (label: string, seconds: number | null, testId: string) => (
    <div className="flex items-center justify-between text-xs">
      <span className="text-(--text-secondary)">{label}</span>
      <span data-testid={testId} className="font-mono font-semibold">
        {seconds === null ? "—" : seconds === 0 ? "Unlocked" : formatCountdown(seconds)}
      </span>
    </div>
  );

  const actionButton = (
    testId: string,
    label: string,
    enabled: boolean,
    action: Exclude<PendingAction, null>,
    fn: (gameCode: string, address: string) => Promise<string>,
    successMessage: string
  ) => (
    <button
      type="button"
      data-testid={testId}
      disabled={!enabled || pending !== null}
      onClick={() => void run(action, fn, successMessage)}
      className="w-full py-2 rounded-lg text-sm font-bold bg-(--accent-dark) hover:bg-(--accent-primary) disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
    >
      {pending === action ? "Waiting for wallet…" : label}
    </button>
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="escrow-recovery-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm bg-(--bg-secondary) border border-(--border) rounded-2xl p-4 flex flex-col gap-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h2 id="escrow-recovery-title" className="text-base font-bold">
            Escrow recovery
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="text-(--text-tertiary)">
            ✕
          </button>
        </div>
        <p className="text-xs text-(--text-tertiary)">
          Game <span className="font-mono">{gameCode}</span> · funds are held by the escrow contract
          and these actions are signed by your wallet only.
        </p>

        {loadError && (
          <p role="alert" className="text-xs text-red-400">
            {loadError}
          </p>
        )}
        {!match && !loadError && <p className="text-xs text-(--text-secondary)">Loading escrow state…</p>}

        {state && (
          <>
            <div className="flex flex-col gap-1.5" data-testid="escrow-status">
              <div className="flex items-center justify-between text-xs">
                <span className="text-(--text-secondary)">Match</span>
                <span className="font-semibold capitalize">{state.matchStatus}</span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-(--text-secondary)">Dispute</span>
                <span data-testid="dispute-status" className="font-semibold">
                  {dispute?.disputed ? dispute.status : "None"}
                </span>
              </div>
              {countdownRow("Creator cancel (24h)", state.creatorCancelRemaining, "cancel-countdown")}
              {countdownRow("Dispute timelock (48h)", state.disputeLockRemaining, "dispute-countdown")}
              {countdownRow("Emergency refund (72h)", state.emergencyRefundRemaining, "refund-countdown")}
            </div>

            <div className="flex flex-col gap-2">
              {state.role === "creator" &&
                state.matchStatus === "pending" &&
                actionButton(
                  "cancel-button",
                  "Cancel match & reclaim deposit",
                  state.canCancel,
                  "cancel",
                  cancelExpiredMatch,
                  "Match cancelled — deposit returned"
                )}
              {state.matchStatus === "active" &&
                actionButton(
                  "dispute-button",
                  "Raise dispute",
                  state.canRaiseDispute,
                  "dispute",
                  raiseDispute,
                  "Dispute raised — funds locked for 48h"
                )}
              {state.matchStatus === "active" &&
                actionButton(
                  "refund-button",
                  "Claim emergency refund",
                  state.canEmergencyRefund,
                  "refund",
                  claimEmergencyRefund,
                  "Emergency refund claimed"
                )}
              {state.role === "spectator" && (
                <p className="text-xs text-(--text-tertiary)">
                  Connect the wallet that staked in this match to use recovery actions.
                </p>
              )}
              {state.matchStatus === "closed" && (
                <p className="text-xs text-(--text-tertiary)">This match is settled; nothing to recover.</p>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
