/**
 * Pure timing / eligibility logic for the escrow recovery modal (#899).
 * Constants mirror the Soroban escrow contract.
 */

/** `DISPUTE_TIMELOCK_SECS` — lock applied after `raise_dispute`. */
export const DISPUTE_TIMELOCK_SECONDS = 172_800; // 48h
/** `EMERGENCY_TIMEOUT_SECONDS` — active match self-refund window. */
export const EMERGENCY_TIMEOUT_SECONDS = 259_200; // 72h
/**
 * Waiting period before the creator may cancel an unjoined match from the UI.
 * The contract's `cancel_pending_match` has no on-chain wait; this is a
 * product-level guard so a match is not cancelled while an opponent may still
 * be on their way to join.
 */
export const CREATOR_CANCEL_SECONDS = 86_400; // 24h

/** Numeric `MatchStatus` values returned by `GET /api/escrow/:gameCode`. */
export const MATCH_STATUS = {
  Pending: 0,
  Active: 1,
  Resolved: 2,
  Refunded: 3,
  EmergencyRefunded: 4,
} as const;

export interface EscrowMatchSnapshot {
  player1: string;
  player2: string | null;
  /** Unix seconds when the match was created on-chain. */
  createdAt: number;
  status: number;
}

export interface EscrowDisputeSnapshot {
  disputed: boolean;
  raisedBy?: string;
  /** Unix seconds when the dispute timelock ends. */
  releaseAt?: number;
  status?: string;
}

/**
 * Normalizes `GET /api/escrow/:gameCode/dispute` data. The backend returns
 * `{ status: 0, statusLabel: "locked", releaseAt, ... }` for an existing
 * dispute (and 404 when there is none, which callers pass as `null`).
 */
export function normalizeDispute(raw: unknown): EscrowDisputeSnapshot {
  if (!raw || typeof raw !== "object") return { disputed: false };
  const d = raw as Record<string, unknown>;
  if (d.disputed === false) return { disputed: false };
  const label = String(d.statusLabel ?? d.status ?? "").toLowerCase();
  const locked = label === "locked" || d.status === 0;
  return {
    disputed: true,
    raisedBy: typeof d.raisedBy === "string" ? d.raisedBy : undefined,
    releaseAt: d.releaseAt === undefined ? undefined : Number(d.releaseAt),
    status: locked ? "Locked" : "Settled",
  };
}

export interface RecoveryState {
  role: "creator" | "opponent" | "spectator";
  matchStatus: "pending" | "active" | "closed";
  /** Seconds until each action unlocks; 0 when already unlocked, null when not applicable. */
  creatorCancelRemaining: number | null;
  emergencyRefundRemaining: number | null;
  disputeLockRemaining: number | null;
  canCancel: boolean;
  canRaiseDispute: boolean;
  canEmergencyRefund: boolean;
}

const remaining = (unlockAtSec: number, nowMs: number) =>
  Math.max(0, Math.ceil(unlockAtSec - nowMs / 1000));

/** Formats seconds as `HHh MMm SSs` (hours uncapped, e.g. `71h 59m 59s`). */
export function formatCountdown(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(h)}h ${pad(m)}m ${pad(sec)}s`;
}

/**
 * Works out which recovery actions are available to `playerAddress` at `nowMs`.
 * Mirrors the contract: emergency refund needs an Active match, 72h since
 * creation, and no Locked dispute; disputes need an Active match and no
 * existing dispute; cancel needs a Pending (unjoined) match owned by the
 * caller.
 */
export function computeRecoveryState(
  match: EscrowMatchSnapshot,
  dispute: EscrowDisputeSnapshot | null,
  playerAddress: string | null,
  nowMs: number
): RecoveryState {
  const isCreator = !!playerAddress && match.player1 === playerAddress;
  const isOpponent = !!playerAddress && !!match.player2 && match.player2 === playerAddress;
  const role = isCreator ? "creator" : isOpponent ? "opponent" : "spectator";

  const matchStatus =
    match.status === MATCH_STATUS.Pending
      ? "pending"
      : match.status === MATCH_STATUS.Active
        ? "active"
        : "closed";

  const disputeLocked = !!dispute?.disputed && dispute.status === "Locked";
  const disputeRemaining =
    disputeLocked && dispute?.releaseAt !== undefined ? remaining(dispute.releaseAt, nowMs) : null;

  const creatorCancelRemaining =
    matchStatus === "pending" ? remaining(match.createdAt + CREATOR_CANCEL_SECONDS, nowMs) : null;
  const emergencyRefundRemaining =
    matchStatus === "active" ? remaining(match.createdAt + EMERGENCY_TIMEOUT_SECONDS, nowMs) : null;

  const isPlayer = isCreator || isOpponent;
  return {
    role,
    matchStatus,
    creatorCancelRemaining,
    emergencyRefundRemaining,
    disputeLockRemaining: disputeRemaining,
    canCancel: isCreator && matchStatus === "pending" && creatorCancelRemaining === 0,
    canRaiseDispute: isPlayer && matchStatus === "active" && !dispute?.disputed,
    canEmergencyRefund: isPlayer && matchStatus === "active" && emergencyRefundRemaining === 0 && !disputeLocked,
  };
}
