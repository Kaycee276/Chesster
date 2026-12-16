process.env.COORDINATOR_SECRET_KEY = "dummy-secret-key";
process.env.ESCROW_CONTRACT_ADDRESS = "CCO5ZQKTAUJ4JXZLVK3NWE5RNWAT2KZDNEDP4NLN7AU35KK4VE7XGO4Q";
process.env.COORDINATOR_TX_MAX_RETRIES = "3";
process.env.COORDINATOR_TX_BASE_DELAY_MS = "1";
process.env.COORDINATOR_TX_MAX_DELAY_MS = "5";

const { Keypair, rpc, TransactionBuilder, Contract, xdr, scValToNative, nativeToScVal } = require("@stellar/stellar-sdk");
const express = require("express");
const request = require("supertest");
const escrowService = require("../services/escrowService");
const escrowRoutes = require("../routes/escrowRoutes");
const gameModel = require("../models/gameModel");
const supabase = require("../config/supabase");
const prisma = require("../config/prisma");

jest.mock("../config/prisma", () => ({
  game: {
    findUnique: jest.fn(),
    update: jest.fn(),
  },
}));

jest.mock("@stellar/stellar-sdk", () => {
  return {
    Networks: { TESTNET: "Test SDF Network ; September 2015" },
    Keypair: {
      fromSecret: jest.fn().mockReturnValue({
        publicKey: jest.fn().mockReturnValue("GBELXTVUSO745SBIL6OINE3FR3YB4BTXKOL5BY7LK6GC5AOQJCZOVMBX"),
        sign: jest.fn(),
      }),
      fromPublicKey: jest.fn().mockImplementation((pubKey) => {
        if (!pubKey || !/^G[A-Z2-7]{55}$/.test(pubKey)) {
          throw new Error("Invalid public key");
        }
        return {
          publicKey: () => pubKey,
          verify: jest.fn().mockImplementation((_msg, sigBuf) => sigBuf.toString("utf8") === "valid-sig"),
        };
      }),
    },
    rpc: {
      Server: jest.fn().mockImplementation(() => ({
        getAccount: jest.fn().mockResolvedValue({
          sequenceNumber: () => "1000000",
        }),
        prepareTransaction: jest.fn().mockResolvedValue({
          sign: jest.fn(),
        }),
        sendTransaction: jest.fn().mockResolvedValue({
          status: "PENDING",
          hash: "test-hash",
        }),
        getTransaction: jest.fn().mockResolvedValue({
          status: "SUCCESS",
          resultMetaXdr: "mock_result_meta_xdr",
        }),
        simulateTransaction: jest.fn().mockResolvedValue({
          result: {
            retval: "mock-scval",
          },
          minResourceFee: "100000",
        }),
      })),
      Account: jest.fn(),
    },
    Contract: jest.fn().mockImplementation(() => ({
      call: jest.fn().mockReturnValue("mock-operation"),
    })),
    TransactionBuilder: Object.assign(
      jest.fn().mockImplementation(() => ({
        addOperation: jest.fn().mockReturnThis(),
        setTimeout: jest.fn().mockReturnThis(),
        build: jest.fn().mockReturnValue("mock-tx"),
      })),
      {
        buildFeeBumpTransaction: jest.fn().mockImplementation((source, fee, inner, network) => ({
          feeSource: typeof source === "object" && source.publicKey ? source.publicKey() : source,
          fee,
          innerTx: inner,
          networkPassphrase: network,
          sign: jest.fn(),
        })),
        BASE_FEE: 100,
        MIN_FEE: 100,
      }
    ),
    xdr: {
      ScVal: {
        scvVoid: jest.fn().mockReturnValue("mock-void"),
      },
    },
    scValToNative: jest.fn().mockReturnValue({
      game_code: "GAME123",
      player1: "PLAYER1",
      player2: "PLAYER2",
      wager_amount: 100n,
      total_staked: 200n,
      created_at: 1000n,
      status: 1,
      winner: null,
    }),
    nativeToScVal: jest.fn().mockReturnValue("mock-scval"),
  };
});

jest.mock("../config/supabase", () => {
  const tableData = {
    games: [],
  };

  const createBuilder = (tableName) => {
    let selectedData = tableData[tableName] || [];
    let filterField = null;
    let filterVal = null;
    let updatePayload = null;

    const builder = {
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockImplementation((field, val) => {
        filterField = field;
        filterVal = val;
        return builder;
      }),
      update: jest.fn().mockImplementation((payload) => {
        updatePayload = payload;
        return builder;
      }),
      single: jest.fn().mockImplementation(() => {
        const item = selectedData.find((r) => !filterField || r[filterField] === filterVal);
        return Promise.resolve({ data: item || null, error: item ? null : { message: "Not found" } });
      }),
      then: (resolve, reject) => {
        if (updatePayload && filterField) {
          selectedData = selectedData.map((r) => {
            if (r[filterField] === filterVal) {
              return { ...r, ...updatePayload };
            }
            return r;
          });
          tableData[tableName] = selectedData;
        }
        return Promise.resolve({ data: selectedData, error: null }).then(resolve, reject);
      },
    };
    return builder;
  };

  return {
    from: jest.fn().mockImplementation((table) => createBuilder(table)),
    __tableData: tableData,
    __reset() {
      tableData.games = [];
    },
  };
});

describe("Escrow Recovery Simulation Tests", () => {
  let serverInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    escrowService.init();
    const results = rpc.Server.mock.results;
    serverInstance = results[results.length - 1].value;
  });

  describe("RPC Timeout and Polling Handling", () => {
    it("should poll getTransaction until SUCCESS when initially NOT_FOUND", async () => {
      let pollCount = 0;
      serverInstance.getTransaction.mockImplementation(() => {
        pollCount++;
        if (pollCount < 3) {
          return Promise.resolve({ status: "NOT_FOUND" });
        }
        return Promise.resolve({
          status: "SUCCESS",
          hash: "tx_polled_success",
        });
      });

      const res = await escrowService.resolveMatch("TEST_TIMEOUT", "GBELXTVUSO745SBIL6OINE3FR3YB4BTXKOL5BY7LK6GC5AOQJCZOVMBX");
      expect(res.status).toBe("SUCCESS");
      expect(pollCount).toBe(3);
    });

    it("should retry when sendTransaction throws a transient network timeout", async () => {
      let sendAttempts = 0;
      serverInstance.sendTransaction.mockImplementation(() => {
        sendAttempts++;
        if (sendAttempts < 2) {
          const timeoutErr = new Error("ETIMEDOUT: Connection timed out");
          return Promise.reject(timeoutErr);
        }
        return Promise.resolve({
          status: "PENDING",
          hash: "tx_recovered_hash",
        });
      });

      const res = await escrowService.resolveMatch("TEST_RETRY_NET", "GBELXTVUSO745SBIL6OINE3FR3YB4BTXKOL5BY7LK6GC5AOQJCZOVMBX");
      expect(res.status).toBe("SUCCESS");
      expect(sendAttempts).toBe(2);
    });
  });

  describe("HTTP 429 Rate Limiting & Backoff", () => {
    it("should retry and succeed when Soroban RPC returns HTTP 429", async () => {
      let attempts = 0;
      serverInstance.sendTransaction.mockImplementation(() => {
        attempts++;
        if (attempts < 3) {
          const err = new Error("Too Many Requests");
          err.response = { status: 429 };
          return Promise.reject(err);
        }
        return Promise.resolve({
          status: "PENDING",
          hash: "tx_rate_limit_recovered",
        });
      });

      const res = await escrowService.resolveMatch("TEST_429", "GBELXTVUSO745SBIL6OINE3FR3YB4BTXKOL5BY7LK6GC5AOQJCZOVMBX");
      expect(res.status).toBe("SUCCESS");
      expect(attempts).toBe(3);
    });

    it("should correctly identify retryable vs non-retryable HTTP error codes", () => {
      expect(escrowService.isRetryableError({ response: { status: 429 } })).toBe(true);
      expect(escrowService.isRetryableError({ response: { status: 502 } })).toBe(true);
      expect(escrowService.isRetryableError({ response: { status: 503 } })).toBe(true);
      expect(escrowService.isRetryableError({ response: { status: 504 } })).toBe(true);
      expect(escrowService.isRetryableError({ response: { status: 400 } })).toBe(false);
      expect(escrowService.isRetryableError({ response: { status: 404 } })).toBe(false);
    });
  });

  describe("Sequence Number Race Recovery (tx_bad_seq)", () => {
    it("should retry and recover on sequence-number conflict", async () => {
      let attempts = 0;
      serverInstance.sendTransaction.mockImplementation(() => {
        attempts++;
        if (attempts === 1) {
          const seqErr = new Error("tx_bad_seq");
          return Promise.reject(seqErr);
        }
        return Promise.resolve({
          status: "PENDING",
          hash: "tx_seq_recovered",
        });
      });

      const res = await escrowService.resolveMatch("TEST_SEQ", "GBELXTVUSO745SBIL6OINE3FR3YB4BTXKOL5BY7LK6GC5AOQJCZOVMBX");
      expect(res.status).toBe("SUCCESS");
      expect(attempts).toBe(2);
      expect(serverInstance.getAccount).toHaveBeenCalledTimes(2);
    });
  });

  describe("Refund After Abandoned Lobby", () => {
    it("should successfully trigger refundUnresolvedMatch for abandoned matches", async () => {
      const res = await escrowService.refundUnresolvedMatch("TEST_REFUND");
      expect(res.status).toBe("SUCCESS");
    });
  });

  describe("Database Status Transitions via _settleEscrow", () => {
    it("should mark match as settled when on-chain state is already RESOLVED", async () => {
      jest.spyOn(escrowService, "getMatch").mockResolvedValueOnce({
        status: 2, // RESOLVED
        createdAt: 1000n,
        player1: "PLAYER1",
        player2: "PLAYER2",
      });

      const updateSpy = jest.fn().mockReturnValue({ eq: jest.fn().mockResolvedValue({}) });
      jest.spyOn(supabase, "from").mockReturnValue({ update: updateSpy });

      await gameModel._settleEscrow("GAME_RESOLVED", { wager_amount: "10" }, "white");

      expect(updateSpy).toHaveBeenCalledWith({ escrow_status: "settled" });
    });

    it("should mark match as refunded when on-chain state is already REFUNDED", async () => {
      jest.spyOn(escrowService, "getMatch").mockResolvedValueOnce({
        status: 3, // REFUNDED
        createdAt: 1000n,
        player1: "PLAYER1",
        player2: "PLAYER2",
      });

      const updateSpy = jest.fn().mockReturnValue({ eq: jest.fn().mockResolvedValue({}) });
      jest.spyOn(supabase, "from").mockReturnValue({ update: updateSpy });

      await gameModel._settleEscrow("GAME_REFUNDED", { wager_amount: "10" }, "white");

      expect(updateSpy).toHaveBeenCalledWith({ escrow_status: "refunded" });
    });

    it("should refund match and transition to refunded when on-chain state is PENDING", async () => {
      jest.spyOn(escrowService, "getMatch").mockResolvedValueOnce({
        status: 0, // PENDING
        createdAt: 1000n,
        player1: "PLAYER1",
        player2: null,
      });

      jest.spyOn(escrowService, "refundUnresolvedMatch").mockResolvedValueOnce({
        status: "SUCCESS",
        hash: "refund_tx_123",
      });

      const updateSpy = jest.fn().mockReturnValue({ eq: jest.fn().mockResolvedValue({}) });
      jest.spyOn(supabase, "from").mockReturnValue({ update: updateSpy });

      await gameModel._settleEscrow("GAME_PENDING", { wager_amount: "10" }, "white");

      expect(updateSpy).toHaveBeenCalledWith({
        escrow_status: "refunded",
        escrow_resolve_tx: "refund_tx_123",
      });
    });

    it("should recover and mark settled if resolveMatch threw but on-chain recheck is RESOLVED", async () => {
      jest.spyOn(escrowService, "getMatch")
        .mockResolvedValueOnce({
          status: 1, // ACTIVE
          createdAt: 1000n,
          player1: "PLAYER1",
          player2: "PLAYER2",
        })
        .mockResolvedValueOnce({
          status: 2, // RESOLVED on recheck
          createdAt: 1000n,
          player1: "PLAYER1",
          player2: "PLAYER2",
        });

      jest.spyOn(escrowService, "resolveWithWinner").mockRejectedValueOnce(new Error("Timeout waiting for ledger"));

      const updateSpy = jest.fn().mockReturnValue({ eq: jest.fn().mockResolvedValue({}) });
      jest.spyOn(supabase, "from").mockReturnValue({ update: updateSpy });

      await gameModel._settleEscrow("GAME_RACE", { wager_amount: "10" }, "white");

      expect(updateSpy).toHaveBeenCalledWith({ escrow_status: "settled" });
    });

    it("should mark escrow as failed if resolveMatch throws and recheck is not resolved", async () => {
      jest.spyOn(escrowService, "getMatch")
        .mockResolvedValueOnce({
          status: 1, // ACTIVE
          createdAt: 1000n,
          player1: "PLAYER1",
          player2: "PLAYER2",
        })
        .mockResolvedValueOnce({
          status: 1, // Still ACTIVE on recheck
          createdAt: 1000n,
          player1: "PLAYER1",
          player2: "PLAYER2",
        });

      jest.spyOn(escrowService, "resolveWithWinner").mockRejectedValueOnce(new Error("RPC submission fatal error"));

      const updateSpy = jest.fn().mockReturnValue({ eq: jest.fn().mockResolvedValue({}) });
      jest.spyOn(supabase, "from").mockReturnValue({ update: updateSpy });

      await gameModel._settleEscrow("GAME_FAILED", { wager_amount: "10" }, "white");

      expect(updateSpy).toHaveBeenCalledWith({ escrow_status: "failed" });
    });
  });

  describe("Unhandled Rejections and Resource Cleanliness", () => {
    it("should not produce unhandled promise rejections during simulation", async () => {
      const rejections = [];
      const onUnhandled = (err) => rejections.push(err);
      process.on("unhandledRejection", onUnhandled);

      try {
        serverInstance.sendTransaction.mockRejectedValueOnce(new Error("Simulated network drop"));
        serverInstance.getAccount.mockRejectedValueOnce(new Error("Simulated account fetch error"));

        await expect(escrowService.resolveMatch("UNHANDLED_TEST", "GBELXTVUSO745SBIL6OINE3FR3YB4BTXKOL5BY7LK6GC5AOQJCZOVMBX")).rejects.toThrow();
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(rejections).toHaveLength(0);
      } finally {
        process.removeListener("unhandledRejection", onUnhandled);
      }
    });
  });

  describe("Dead-Letter Queue (DLQ) & Idempotent Retry Worker (Issue #748)", () => {
    const escrowDeadLetterWorker = require("../workers/escrowDeadLetterWorker");

    let mockRedis;

    beforeEach(() => {
      mockRedis = {
        rpush: jest.fn().mockResolvedValue(1),
        lpop: jest.fn().mockResolvedValue(null),
      };
    });

    it("idempotency check: clears retry without re-submitting if match is already settled on-chain", async () => {
      jest.spyOn(escrowService, "getMatch").mockResolvedValueOnce({
        status: 2, // RESOLVED / SETTLED
        createdAt: 1000n,
      });

      const res = await escrowDeadLetterWorker.processEscrowRetry(
        { matchId: "MATCH_ALREADY_SETTLED", action: "resolve", winner: "PLAYER1", attempts: 1 },
        mockRedis
      );

      expect(res.success).toBe(true);
      expect(res.alreadySettled).toBe(true);
      expect(mockRedis.rpush).not.toHaveBeenCalled();
    });

    it("escalates to queue:escrow:dead and ESCALATED_MANUAL_REVIEW after 5 failed retries", async () => {
      jest.spyOn(escrowService, "getMatch").mockResolvedValueOnce({
        status: 1, // ACTIVE
        createdAt: 1000n,
      });

      const updateSpy = jest.fn().mockReturnValue({ eq: jest.fn().mockResolvedValue({}) });
      jest.spyOn(supabase, "from").mockReturnValue({ update: updateSpy });

      const res = await escrowDeadLetterWorker.processEscrowRetry(
        { matchId: "MATCH_EXHAUSTED", action: "resolve", winner: "PLAYER1", attempts: 5 },
        mockRedis
      );

      expect(res.success).toBe(false);
      expect(res.exhausted).toBe(true);
      expect(mockRedis.rpush).toHaveBeenCalledWith(
        "queue:escrow:dead",
        expect.stringContaining("Exhausted 5 settlement retries")
      );
      expect(updateSpy).toHaveBeenCalledWith({ escrow_status: "ESCALATED_MANUAL_REVIEW" });
    });

    it("recovers transient failure with refreshed sequence number and marks settled", async () => {
      jest.spyOn(escrowService, "getMatch").mockResolvedValueOnce({
        status: 1, // ACTIVE
        createdAt: 1000n,
      });

      jest.spyOn(escrowService, "resolveWithWinner").mockResolvedValueOnce({
        hash: "recovered-tx-hash-123",
      });

      const updateSpy = jest.fn().mockReturnValue({ eq: jest.fn().mockResolvedValue({}) });
      jest.spyOn(supabase, "from").mockReturnValue({ update: updateSpy });

      const res = await escrowDeadLetterWorker.processEscrowRetry(
        { matchId: "MATCH_TRANSIENT_RECOVER", action: "resolve", winner: "PLAYER1", winnerAddress: "PLAYER1_ADDR", attempts: 2 },
        mockRedis
      );

      expect(res.success).toBe(true);
      expect(res.receipt.hash).toBe("recovered-tx-hash-123");
      expect(updateSpy).toHaveBeenCalledWith({
        escrow_status: "settled",
        escrow_resolve_tx: "recovered-tx-hash-123",
      });
    });

    it("re-enqueues to queue:escrow:retry with incremented attempts when recoverable error occurs", async () => {
      jest.spyOn(escrowService, "getMatch").mockResolvedValueOnce({
        status: 1, // ACTIVE
        createdAt: 1000n,
      });

      jest.spyOn(escrowService, "resolveWithWinner").mockRejectedValueOnce(new Error("tx_bad_seq"));

      const res = await escrowDeadLetterWorker.processEscrowRetry(
        { matchId: "MATCH_RETRYABLE_FAIL", action: "resolve", winner: "PLAYER1", winnerAddress: "PLAYER1_ADDR", attempts: 1 },
        mockRedis
      );

      expect(res.success).toBe(false);
      expect(res.retryScheduled).toBe(true);
      expect(res.attempts).toBe(2);
      expect(mockRedis.rpush).toHaveBeenCalledWith(
        "queue:escrow:retry",
        expect.stringContaining("tx_bad_seq")
      );
    });

    it("enqueueEscrowRetry helper serializes intent into Redis queue", async () => {
      const enqueued = await escrowService.enqueueEscrowRetry(
        { matchId: "GAME_ENQUEUE_TEST", action: "resolve", winner: "white" },
        mockRedis
      );

      expect(enqueued).toBe(true);
      expect(mockRedis.rpush).toHaveBeenCalledWith(
        "queue:escrow:retry",
        expect.stringContaining("GAME_ENQUEUE_TEST")
      );
    });
  });

  describe("Dispute & Refund Service Methods and REST Endpoints (Issue #885)", () => {
    const VALID_PUBKEY = "GBELXTVUSO745SBIL6OINE3FR3YB4BTXKOL5BY7LK6GC5AOQJCZOVMBX";
    const VALID_SIG_B64 = Buffer.from("valid-sig").toString("base64");

    function buildApp() {
      const app = express();
      app.use(express.json());
      app.use("/api/escrow", escrowRoutes);
      return app;
    }

    beforeEach(() => {
      prisma.game.findUnique.mockReset();
      prisma.game.update.mockReset();
    });

    it("escrowService.getDispute returns normalized dispute data when on-chain dispute exists", async () => {
      scValToNative.mockReturnValueOnce({
        game_code: "DISP01",
        raised_by: VALID_PUBKEY,
        created_at: 1700000000n,
        release_at: 1700172800n,
        status: 0,
      });

      const dispute = await escrowService.getDispute("DISP01");

      expect(dispute).toEqual({
        gameCode: "DISP01",
        raisedBy: VALID_PUBKEY,
        createdAt: 1700000000,
        releaseAt: 1700172800,
        status: 0,
        statusLabel: "locked",
      });
    });

    it("escrowService.getDispute returns null on EscrowError::DisputeNotFound (#24)", async () => {
      serverInstance.simulateTransaction.mockResolvedValueOnce({
        error: "HostError: Error(Contract, #24)",
      });

      const dispute = await escrowService.getDispute("NO_DISPUTE");
      expect(dispute).toBeNull();
    });

    it("escrowService.claimRefund submits claim_refund with caller address and returns receipt", async () => {
      const receipt = await escrowService.claimRefund("REFUND01", VALID_PUBKEY);

      expect(receipt.status).toBe("SUCCESS");
      expect(receipt.hash).toBe("test-hash");
      expect(nativeToScVal).toHaveBeenCalledWith(VALID_PUBKEY, { type: "address" });
    });

    it("GET /api/escrow/:gameCode/dispute returns 200 with dispute payload when found", async () => {
      const disputePayload = {
        gameCode: "DISP42",
        raisedBy: VALID_PUBKEY,
        createdAt: 1700000000,
        releaseAt: 1700172800,
        status: 0,
        statusLabel: "locked",
      };
      jest.spyOn(escrowService, "getDispute").mockResolvedValueOnce(disputePayload);

      const res = await request(buildApp()).get("/api/escrow/DISP42/dispute");

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ success: true, data: disputePayload });
    });

    it("GET /api/escrow/:gameCode/dispute returns 404 when no dispute exists", async () => {
      jest.spyOn(escrowService, "getDispute").mockResolvedValueOnce(null);

      const res = await request(buildApp()).get("/api/escrow/MISSING1/dispute");

      expect(res.status).toBe(404);
      expect(res.body).toEqual({ success: false, error: "Dispute not found" });
    });

    it("POST /api/escrow/refund rejects unauthenticated requests with 401", async () => {
      const res = await request(buildApp())
        .post("/api/escrow/refund")
        .send({ gameCode: "GAME123" });

      expect(res.status).toBe(401);
    });

    it("POST /api/escrow/refund validates request body with Zod and rejects missing gameCode with 400", async () => {
      const res = await request(buildApp())
        .post("/api/escrow/refund")
        .set("x-signature", VALID_SIG_B64)
        .set("x-timestamp", String(Date.now()))
        .set("x-public-key", VALID_PUBKEY)
        .send({ gameCode: "" });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });

    it("POST /api/escrow/refund returns 404 when game is not found in database", async () => {
      prisma.game.findUnique.mockResolvedValueOnce(null);

      const res = await request(buildApp())
        .post("/api/escrow/refund")
        .set("x-signature", VALID_SIG_B64)
        .set("x-timestamp", String(Date.now()))
        .set("x-public-key", VALID_PUBKEY)
        .send({ gameCode: "UNKNOWN99" });

      expect(res.status).toBe(404);
      expect(res.body).toEqual({ success: false, error: "Game not found" });
    });

    it("POST /api/escrow/refund invokes claimRefund and updates Prisma escrow_refund_status and escrow_refund_tx", async () => {
      prisma.game.findUnique.mockResolvedValueOnce({
        id: "uuid-1",
        game_code: "REFUND99",
        player_white_address: VALID_PUBKEY,
      });
      prisma.game.update.mockResolvedValueOnce({
        game_code: "REFUND99",
        escrow_refund_status: "refunded",
        escrow_refund_tx: "refund-tx-hash-999",
      });
      const claimSpy = jest.spyOn(escrowService, "claimRefund").mockResolvedValueOnce({
        status: "SUCCESS",
        hash: "refund-tx-hash-999",
        ledger: 12345,
      });

      const res = await request(buildApp())
        .post("/api/escrow/refund")
        .set("x-signature", VALID_SIG_B64)
        .set("x-timestamp", String(Date.now()))
        .set("x-public-key", VALID_PUBKEY)
        .send({ gameCode: "REFUND99" });

      expect(res.status).toBe(200);
      expect(claimSpy).toHaveBeenCalledWith("REFUND99", VALID_PUBKEY);
      expect(prisma.game.update).toHaveBeenCalledWith({
        where: { game_code: "REFUND99" },
        data: {
          escrow_refund_status: "refunded",
          escrow_refund_tx: "refund-tx-hash-999",
        },
      });
      expect(res.body).toEqual({
        success: true,
        gameCode: "REFUND99",
        callerAddress: VALID_PUBKEY,
        escrow_refund_status: "refunded",
        escrow_refund_tx: "refund-tx-hash-999",
        txHash: "refund-tx-hash-999",
        blockNumber: 12345,
      });
    });

    it("POST /api/escrow/refund returns 409 when contract rejects due to TimeoutNotReached", async () => {
      prisma.game.findUnique.mockResolvedValueOnce({ id: "uuid-2", game_code: "EARLY1" });
      jest.spyOn(escrowService, "claimRefund").mockRejectedValueOnce(new Error("EscrowError::TimeoutNotReached"));

      const res = await request(buildApp())
        .post("/api/escrow/refund")
        .set("x-signature", VALID_SIG_B64)
        .set("x-timestamp", String(Date.now()))
        .set("x-public-key", VALID_PUBKEY)
        .send({ gameCode: "EARLY1" });

      expect(res.status).toBe(409);
      expect(res.body.success).toBe(false);
    });
  });
});
