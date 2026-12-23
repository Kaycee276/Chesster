import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  call: vi.fn().mockReturnValue("op"),
  getAccount: vi.fn().mockResolvedValue({}),
  prepareTransaction: vi.fn().mockResolvedValue({ toXDR: () => "xdr" }),
  sendTransaction: vi.fn().mockResolvedValue({ status: "PENDING", hash: "tx-hash" }),
  getTransaction: vi.fn().mockResolvedValue({ status: "SUCCESS" }),
  sign: vi.fn().mockResolvedValue("signed-xdr"),
}));

vi.mock("@stellar/stellar-sdk", () => ({
  Networks: { TESTNET: "testnet" },
  rpc: {
    Server: vi.fn().mockImplementation(function () { return {
      getAccount: mocks.getAccount,
      prepareTransaction: mocks.prepareTransaction,
      sendTransaction: mocks.sendTransaction,
      getTransaction: mocks.getTransaction,
    }; }),
  },
  Contract: vi.fn().mockImplementation(function () { return { call: mocks.call }; }),
  nativeToScVal: vi.fn((value: string, opts: { type: string }) => `${opts.type}:${value}`),
  TransactionBuilder: Object.assign(
    vi.fn().mockImplementation(function () {
      return {
        addOperation: vi.fn().mockReturnThis(),
        setTimeout: vi.fn().mockReturnThis(),
        build: vi.fn().mockReturnValue("tx"),
      };
    }),
    { fromXDR: vi.fn().mockReturnValue("signed-tx") }
  ),
}));
vi.mock("./walletKit", () => ({ signTransactionWithWalletKit: mocks.sign }));

import { cancelExpiredMatch, claimEmergencyRefund, raiseDispute } from "./stellarService";
import { useToastStore } from "../store/toastStore";

const PLAYER = "G" + "A".repeat(55);

describe("escrow recovery transactions (#899)", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_ESCROW_CONTRACT_ADDRESS", "CESCROW");
    mocks.call.mockClear();
    mocks.getAccount.mockClear();
    mocks.sign.mockClear();
    mocks.sendTransaction.mockResolvedValue({ status: "PENDING", hash: "tx-hash" });
    mocks.getTransaction.mockResolvedValue({ status: "SUCCESS" });
    useToastStore.setState({ toasts: [] });
  });

  it("raiseDispute calls raise_dispute(game_code, player) and returns the hash", async () => {
    await expect(raiseDispute("GAME1", PLAYER)).resolves.toBe("tx-hash");
    expect(mocks.call).toHaveBeenCalledWith("raise_dispute", "string:GAME1", `address:${PLAYER}`);
    expect(mocks.sign).toHaveBeenCalledWith("xdr", PLAYER, expect.any(String));
  });

  it("claimEmergencyRefund calls emergency_refund(caller, game_code)", async () => {
    await claimEmergencyRefund("GAME1", PLAYER);
    expect(mocks.call).toHaveBeenCalledWith("emergency_refund", `address:${PLAYER}`, "string:GAME1");
  });

  it("cancelExpiredMatch calls cancel_pending_match(game_code, player1)", async () => {
    await cancelExpiredMatch("GAME1", PLAYER);
    expect(mocks.call).toHaveBeenCalledWith("cancel_pending_match", "string:GAME1", `address:${PLAYER}`);
  });

  it("rejects secret keys before touching the network", async () => {
    await expect(raiseDispute("GAME1", "S" + "A".repeat(55))).rejects.toThrow(/secret/i);
    expect(mocks.getAccount).not.toHaveBeenCalled();
  });

  it("maps a rejected signature to a toast and re-throws", async () => {
    mocks.sign.mockRejectedValueOnce(new Error("User rejected the request"));
    await expect(claimEmergencyRefund("GAME1", PLAYER)).rejects.toThrow();
    expect(useToastStore.getState().toasts.some((t) => /cancelled/i.test(t.message))).toBe(true);
  });

  it("surfaces a failed on-chain result", async () => {
    mocks.getTransaction.mockResolvedValueOnce({ status: "FAILED" });
    await expect(raiseDispute("GAME1", PLAYER)).rejects.toThrow(/Transaction failed/);
  });
});
