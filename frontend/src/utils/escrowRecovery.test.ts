import { describe, it, expect } from "vitest";
import {
  CREATOR_CANCEL_SECONDS,
  EMERGENCY_TIMEOUT_SECONDS,
  MATCH_STATUS,
  computeRecoveryState,
  normalizeDispute,
  formatCountdown,
  type EscrowMatchSnapshot,
} from "./escrowRecovery";

const ME = "GAAAA";
const OPP = "GBBBB";
const T0 = 1_700_000_000; // unix seconds at match creation

const active: EscrowMatchSnapshot = { player1: ME, player2: OPP, createdAt: T0, status: MATCH_STATUS.Active };
const pending: EscrowMatchSnapshot = { player1: ME, player2: null, createdAt: T0, status: MATCH_STATUS.Pending };
const at = (offsetSec: number) => (T0 + offsetSec) * 1000;

describe("computeRecoveryState (#899)", () => {
  it("keeps emergency refund disabled until 72h have elapsed", () => {
    const early = computeRecoveryState(active, null, ME, at(EMERGENCY_TIMEOUT_SECONDS - 1));
    expect(early.canEmergencyRefund).toBe(false);
    expect(early.emergencyRefundRemaining).toBe(1);

    const exact = computeRecoveryState(active, null, ME, at(EMERGENCY_TIMEOUT_SECONDS));
    expect(exact.canEmergencyRefund).toBe(true);
    expect(exact.emergencyRefundRemaining).toBe(0);
  });

  it("blocks emergency refund while a dispute is locked, like the contract", () => {
    const locked = { disputed: true, status: "Locked", releaseAt: T0 + 400_000 };
    const s = computeRecoveryState(active, locked, ME, at(EMERGENCY_TIMEOUT_SECONDS + 10));
    expect(s.canEmergencyRefund).toBe(false);
    expect(s.canRaiseDispute).toBe(false);
    expect(s.disputeLockRemaining).toBe(400_000 - EMERGENCY_TIMEOUT_SECONDS - 10);
  });

  it("allows raising a dispute on an active match for either player only", () => {
    expect(computeRecoveryState(active, { disputed: false }, OPP, at(10)).canRaiseDispute).toBe(true);
    expect(computeRecoveryState(active, { disputed: false }, "GCCCC", at(10)).canRaiseDispute).toBe(false);
    expect(computeRecoveryState(active, { disputed: false }, null, at(10)).canRaiseDispute).toBe(false);
  });

  it("gates the creator cancel on the 24h window and creator identity", () => {
    expect(computeRecoveryState(pending, null, ME, at(CREATOR_CANCEL_SECONDS - 1)).canCancel).toBe(false);
    expect(computeRecoveryState(pending, null, ME, at(CREATOR_CANCEL_SECONDS)).canCancel).toBe(true);
    expect(computeRecoveryState(pending, null, OPP, at(CREATOR_CANCEL_SECONDS)).canCancel).toBe(false);
  });

  it("offers nothing on a settled match", () => {
    const closed = { ...active, status: MATCH_STATUS.Resolved };
    const s = computeRecoveryState(closed, null, ME, at(EMERGENCY_TIMEOUT_SECONDS * 2));
    expect(s.matchStatus).toBe("closed");
    expect(s.canEmergencyRefund || s.canRaiseDispute || s.canCancel).toBe(false);
  });
});

describe("formatCountdown", () => {
  it("formats hours beyond 24 and clamps negatives", () => {
    expect(formatCountdown(259_199)).toBe("71h 59m 59s");
    expect(formatCountdown(0)).toBe("00h 00m 00s");
    expect(formatCountdown(-5)).toBe("00h 00m 00s");
  });
});

describe("normalizeDispute", () => {
  it("maps the backend dispute payload and the none case", () => {
    expect(normalizeDispute({ status: 0, statusLabel: "locked", raisedBy: "G1", releaseAt: 5 })).toEqual({
      disputed: true,
      raisedBy: "G1",
      releaseAt: 5,
      status: "Locked",
    });
    expect(normalizeDispute({ status: 1, statusLabel: "settled" }).status).toBe("Settled");
    expect(normalizeDispute({ disputed: false })).toEqual({ disputed: false });
    expect(normalizeDispute(null)).toEqual({ disputed: false });
  });
});
