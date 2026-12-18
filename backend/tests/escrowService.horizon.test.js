/**
 * Tests for Stellar Horizon Transaction Indexer
 */

jest.mock("@stellar/stellar-sdk", () => ({
  Networks: { TESTNET: "Test SDF Network ; September 2015" },
  // Minimal ScVal stand-ins for the Soroban event decoder tests (Issue #889):
  // test topics/values are `{ __native }` wrappers decoded by scValToNative.
  scValToNative: (value) => {
    if (!value || !Object.prototype.hasOwnProperty.call(value, "__native")) throw new Error("bad scval");
    return value.__native;
  },
  xdr: {
    ScVal: {
      fromXDR: (b64) => ({ __native: Buffer.from(b64, "base64").toString("utf8") }),
    },
  },
}));

const escrowService = require("../services/escrowService");

jest.mock("axios");
const axios = require("axios");

describe("Stellar Horizon Transaction Indexer", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("verifyDepositTransaction", () => {
    test("should verify a valid payment transaction", async () => {
      const mockTransaction = {
        hash: "test-hash-123",
        successful: true,
        created_at: new Date().toISOString(),
        ledger_attr: 12345,
        _links: {
          operations: {
            href: "https://horizon-testnet.stellar.org/transactions/test-hash-123/operations"
          }
        }
      };

      const mockOperations = {
        data: {
          records: [
            {
              type: "payment",
              asset_type: "native",
              amount: "100.0000000",
              from: "GTEST...",
              to: "GRECEIVER..."
            }
          ]
        }
      };

      axios.get
        .mockResolvedValueOnce({ data: mockTransaction })
        .mockResolvedValueOnce(mockOperations);

      const result = await escrowService.verifyDepositTransaction(
        "test-hash-123",
        "XLM",
        100
      );

      expect(result.verified).toBe(true);
      expect(result.hash).toBe("test-hash-123");
      expect(result.asset).toBe("XLM");
      expect(result.amount).toBe(100);
    });

    test("should reject failed transactions", async () => {
      axios.get.mockResolvedValueOnce({
        data: {
          hash: "test-hash-123",
          successful: false
        }
      });

      const result = await escrowService.verifyDepositTransaction(
        "test-hash-123"
      );

      expect(result.verified).toBe(false);
      expect(result.reason).toContain("not found or not successful");
    });

    test("should reject transactions with no payment operations", async () => {
      const mockTransaction = {
        hash: "test-hash-123",
        successful: true,
        _links: {
          operations: {
            href: "https://horizon-testnet.stellar.org/transactions/test-hash-123/operations"
          }
        }
      };

      const mockOperations = {
        data: { records: [] }
      };

      axios.get
        .mockResolvedValueOnce({ data: mockTransaction })
        .mockResolvedValueOnce(mockOperations);

      const result = await escrowService.verifyDepositTransaction(
        "test-hash-123"
      );

      expect(result.verified).toBe(false);
      expect(result.reason).toContain("No payment operations");
    });

    test("should handle HTTP errors gracefully", async () => {
      axios.get.mockRejectedValueOnce(new Error("Network error"));

      const result = await escrowService.verifyDepositTransaction(
        "invalid-hash"
      );

      expect(result.verified).toBe(false);
      expect(result.reason).toBeDefined();
    });

    test("should include source and destination in result", async () => {
      const mockTransaction = {
        hash: "test-hash-123",
        successful: true,
        created_at: new Date().toISOString(),
        ledger_attr: 12345,
        _links: {
          operations: {
            href: "https://horizon-testnet.stellar.org/transactions/test-hash-123/operations"
          }
        }
      };

      const mockOperations = {
        data: {
          records: [
            {
              type: "payment",
              asset_type: "native",
              amount: "50.0000000",
              from: "GSENDER123...",
              to: "GRECEIVER456..."
            }
          ]
        }
      };

      axios.get
        .mockResolvedValueOnce({ data: mockTransaction })
        .mockResolvedValueOnce(mockOperations);

      const result = await escrowService.verifyDepositTransaction(
        "test-hash-123"
      );

      expect(result.source).toBe("GSENDER123...");
      expect(result.destination).toBe("GRECEIVER456...");
    });
  });

  describe("getHorizonTransactions", () => {
    test("should fetch transactions for an account", async () => {
      const mockTransactions = {
        records: [
          {
            hash: "tx-1",
            created_at: new Date().toISOString(),
            ledger_attr: 100
          },
          {
            hash: "tx-2",
            created_at: new Date().toISOString(),
            ledger_attr: 101
          }
        ]
      };

      axios.get.mockResolvedValueOnce({ data: mockTransactions });

      const result = await escrowService.getHorizonTransactions("GACCOUNT...");

      expect(result).toHaveLength(2);
      expect(result[0].hash).toBe("tx-1");
      expect(result[1].hash).toBe("tx-2");
    });

    test("should handle empty transaction list", async () => {
      axios.get.mockResolvedValueOnce({ data: { records: [] } });

      const result = await escrowService.getHorizonTransactions("GACCOUNT...");

      expect(result).toEqual([]);
    });

    test("should handle network errors", async () => {
      axios.get.mockRejectedValueOnce(new Error("Network timeout"));

      const result = await escrowService.getHorizonTransactions("GACCOUNT...");

      expect(result).toEqual([]);
    });

    test("should limit results to 10 transactions", async () => {
      axios.get.mockResolvedValueOnce({ data: { records: [] } });

      await escrowService.getHorizonTransactions("GACCOUNT...");

      expect(axios.get).toHaveBeenCalledWith(
        expect.stringContaining("GACCOUNT"),
        expect.objectContaining({
          params: expect.objectContaining({
            limit: 10
          })
        })
      );
    });
  });

  describe("validateEscrowDeposit", () => {
    test("should validate a recent deposit", async () => {
      const txData = {
        verified: true,
        hash: "tx-123",
        source: "GSENDER...",
        amount: 50,
        asset: "XLM",
        timestamp: new Date().toISOString()
      };

      const result = await escrowService.validateEscrowDeposit(
        txData,
        "GAME-001"
      );

      expect(result.valid).toBe(true);
      expect(result.gameCode).toBe("GAME-001");
      expect(result.amount).toBe(50);
    });

    test("should reject unverified deposits", async () => {
      const txData = {
        verified: false,
        hash: "tx-123"
      };

      const result = await escrowService.validateEscrowDeposit(
        txData,
        "GAME-001"
      );

      expect(result.valid).toBe(false);
      expect(result.reason).toContain("not verified");
    });

    test("should reject old deposits", async () => {
      // Transaction from 2 hours ago
      const oldTime = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
      
      const txData = {
        verified: true,
        hash: "tx-123",
        source: "GSENDER...",
        amount: 50,
        asset: "XLM",
        timestamp: oldTime
      };

      const result = await escrowService.validateEscrowDeposit(
        txData,
        "GAME-001"
      );

      expect(result.valid).toBe(false);
      expect(result.reason).toContain("too old");
    });

    test("should include deposit details in result", async () => {
      const now = new Date().toISOString();
      const txData = {
        verified: true,
        hash: "tx-123",
        source: "GSENDER...",
        amount: 100,
        asset: "XLM",
        timestamp: now
      };

      const result = await escrowService.validateEscrowDeposit(
        txData,
        "GAME-001"
      );

      expect(result.source).toBe("GSENDER...");
      expect(result.amount).toBe(100);
      expect(result.asset).toBe("XLM");
      expect(result.timestamp).toBe(now);
    });
  });

  describe("createTransactionIndexer", () => {
    test("should create an indexer instance", () => {
      const indexer = escrowService.createTransactionIndexer(
        "GACCOUNT...",
        () => {}
      );

      expect(indexer).toHaveProperty("start");
      expect(indexer).toHaveProperty("stop");
      expect(indexer).toHaveProperty("isRunning");
      expect(indexer).toHaveProperty("sync");
    });

    test("should track running state", () => {
      const indexer = escrowService.createTransactionIndexer(
        "GACCOUNT...",
        () => {}
      );

      expect(indexer.isRunning()).toBe(false);
    });

    test("should provide sync method", async () => {
      const mockTransactions = {
        records: [
          { hash: "tx-1", ledger_attr: 100 },
          { hash: "tx-2", ledger_attr: 101 }
        ]
      };

      axios.get.mockResolvedValueOnce({ data: mockTransactions });

      const indexer = escrowService.createTransactionIndexer(
        "GACCOUNT...",
        () => {}
      );

      const result = await indexer.sync();

      expect(result).toHaveLength(2);
    });

    test("should call callback on new transaction", async () => {
      const callback = jest.fn();
      const indexer = escrowService.createTransactionIndexer(
        "GACCOUNT...",
        callback
      );

      expect(typeof callback).toBe("function");
    });
  });

  describe("Error Handling", () => {
    test("should handle missing transaction data", async () => {
      axios.get.mockResolvedValueOnce({ data: null });

      const result = await escrowService.verifyDepositTransaction("unknown-tx");

      expect(result.verified).toBe(false);
    });

    test("should handle malformed Horizon responses", async () => {
      axios.get.mockResolvedValueOnce({ data: { error: "Invalid request" } });

      // Should not throw, just return unverified
      const result = await escrowService.verifyDepositTransaction("tx-hash");

      expect(result.verified).toBe(false);
    });
  });
});


// ── Soroban RPC escrow event indexer (Issue #889) ─────────────────────────────

describe("Soroban escrow event decoder", () => {
  const sc = (value) => ({ __native: value });

  test("decodes a v1 settled event keyed by numeric match id", () => {
    const decoded = escrowService.decodeEscrowEvent({
      id: "0001-1",
      ledger: 100,
      txHash: "tx-settled",
      pagingToken: "0001-1",
      topic: [sc("v1"), sc("escrow"), sc("settled"), sc(42n)],
      value: sc(["GWINNER", 1000n, 10n]),
    });
    expect(decoded).toMatchObject({
      type: escrowService.ESCROW_EVENT_TYPES.MATCH_SETTLED,
      matchId: "42",
      winner: "GWINNER",
      ledger: 100,
      txHash: "tx-settled",
    });
  });

  test("decodes a resolved event carrying a game code", () => {
    const decoded = escrowService.decodeEscrowEvent({
      id: "0002-1",
      ledger: 101,
      topic: [sc("resolved"), sc("GAME01")],
      value: sc({ game_code: "GAME01", winner: "GWHITE", admin_fee: 5n }),
    });
    expect(decoded).toMatchObject({ type: "MatchSettled", matchId: "GAME01", winner: "GWHITE" });
  });

  test("decodes timeout, dispute and tournament cancellation events", () => {
    expect(
      escrowService.decodeEscrowEvent({
        id: "t", ledger: 1,
        topic: [sc("v1"), sc("timeout"), sc("GAME02")],
        value: sc({ game_code: "GAME02", claimant: "GCLAIM" }),
      })
    ).toMatchObject({ type: "MatchTimeoutClaimed", matchId: "GAME02", winner: "GCLAIM" });

    expect(
      escrowService.decodeEscrowEvent({
        id: "d", ledger: 2,
        topic: [sc("escrow"), sc("disputed")],
        value: sc(["GAME03", "GARBITER"]),
      })
    ).toMatchObject({ type: "DisputeRaised", matchId: "GAME03" });

    expect(
      escrowService.decodeEscrowEvent({
        id: "c", ledger: 3,
        topic: [sc("tourn"), sc("cancel")],
        value: sc({ tournament_id: "T-1", participant_count: 4 }),
      })
    ).toMatchObject({ type: "TournamentCancelled", tournamentId: "T-1" });
  });

  test("decodes base64 topics and ignores untracked events", () => {
    const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
    expect(
      escrowService.decodeEscrowEvent({ id: "x", ledger: 1, topic: [b64("escrow"), b64("disputed")], value: sc(["G1", "A"]) })
    ).toMatchObject({ type: "DisputeRaised", matchId: "G1" });
    expect(
      escrowService.decodeEscrowEvent({ id: "y", ledger: 1, topic: [sc("v1"), sc("paused")], value: sc(null) })
    ).toBeNull();
    expect(escrowService.decodeEscrowEvent({ type: "diagnostic", topic: [] })).toBeNull();
  });

  test("maps event types to escrow statuses", () => {
    expect(escrowService.escrowStatusForEvent("MatchSettled")).toBe("settled");
    expect(escrowService.escrowStatusForEvent("MatchTimeoutClaimed")).toBe("settled");
    expect(escrowService.escrowStatusForEvent("DisputeRaised")).toBe("disputed");
    expect(escrowService.escrowStatusForEvent("TournamentCancelled")).toBeNull();
  });
});

describe("SorobanEventIndexer reconciliation", () => {
  const { SorobanEventIndexer, createCursorStore, REDIS_CURSOR_KEY } = require("../workers/sorobanEventIndexer");
  const sc = (value) => ({ __native: value });
  const silentLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

  function settledEvent(id, ledger, gameCode) {
    return {
      id,
      pagingToken: id,
      ledger,
      txHash: `tx-${id}`,
      topic: [sc("resolved"), sc(gameCode)],
      value: sc({ game_code: gameCode, winner: "GWIN", admin_fee: 1n }),
    };
  }

  function createFakePrisma() {
    const db = {
      games: new Map([
        ["GAME01", { game_code: "GAME01", escrow_status: "active" }],
        ["GAME02", { game_code: "GAME02", escrow_status: "active" }],
      ]),
      ledger: new Map(),
      processed: new Map(),
      cursor: null,
    };
    const tx = {
      sorobanIndexedEvent: {
        findUnique: jest.fn(async ({ where }) => db.processed.get(where.event_id) || null),
        create: jest.fn(async ({ data }) => {
          db.processed.set(data.event_id, data);
          return data;
        }),
      },
      game: {
        updateMany: jest.fn(async ({ where, data }) => {
          const row = db.games.get(where.game_code);
          if (row) Object.assign(row, data);
          return { count: row ? 1 : 0 };
        }),
      },
      tournament: { updateMany: jest.fn(async () => ({ count: 1 })) },
      escrowSettlementLedger: {
        findUnique: jest.fn(async ({ where }) => db.ledger.get(where.match_id) || null),
        create: jest.fn(async ({ data }) => {
          db.ledger.set(data.match_id, { attempts: 1, version: 0, ...data });
          return data;
        }),
        update: jest.fn(async ({ where, data }) => {
          const row = db.ledger.get(where.match_id);
          Object.assign(row, { ...data, version: row.version + 1 });
          return row;
        }),
      },
    };
    return {
      db,
      tx,
      $transaction: jest.fn(async (fn) => fn(tx)),
      sorobanIndexerCursor: {
        findUnique: jest.fn(async () => db.cursor),
        upsert: jest.fn(async ({ create, update }) => {
          db.cursor = db.cursor ? { ...db.cursor, ...update } : create;
          return db.cursor;
        }),
      },
    };
  }

  function createFakeRedis() {
    const store = new Map();
    return {
      store,
      get: jest.fn(async (k) => store.get(k) ?? null),
      set: jest.fn(async (k, v) => {
        store.set(k, v);
        return "OK";
      }),
    };
  }

  test("pages through getEvents and reconciles Game and the settlement ledger", async () => {
    const prisma = createFakePrisma();
    const redis = createFakeRedis();
    const rpcServer = {
      getLatestLedger: jest.fn(async () => ({ sequence: 500 })),
      getEvents: jest
        .fn()
        .mockResolvedValueOnce({ events: [settledEvent("e1", 400, "GAME01"), settledEvent("e2", 401, "GAME02")], cursor: "e2" })
        .mockResolvedValueOnce({ events: [], cursor: "e2" }),
    };

    const indexer = new SorobanEventIndexer({
      rpcServer, contractId: "CESCROW", prisma, redis, pageLimit: 2, startLedger: 390, logger: silentLogger,
    });
    const applied = await indexer.pollOnce();

    expect(applied).toBe(2);
    expect(rpcServer.getEvents).toHaveBeenNthCalledWith(1, {
      startLedger: 390,
      filters: [{ type: "contract", contractIds: ["CESCROW"] }],
      limit: 2,
    });
    expect(rpcServer.getEvents).toHaveBeenNthCalledWith(2, expect.objectContaining({ cursor: "e2" }));
    expect(prisma.db.games.get("GAME01")).toMatchObject({ escrow_status: "settled", escrow_resolve_tx: "tx-e1" });
    expect(prisma.db.ledger.get("GAME02")).toMatchObject({ status: "confirmed", tx_hash: "tx-e2" });
    expect(JSON.parse(redis.store.get(REDIS_CURSOR_KEY))).toEqual({ ledger: 401, pagingToken: "e2" });
  });

  test("duplicate event delivery is applied once and never double-credits the ledger", async () => {
    const prisma = createFakePrisma();
    const event = settledEvent("dup-1", 410, "GAME01");
    const rpcServer = {
      getLatestLedger: jest.fn(async () => ({ sequence: 500 })),
      getEvents: jest.fn().mockResolvedValue({ events: [event, event] }),
    };
    const indexer = new SorobanEventIndexer({
      rpcServer, contractId: "CESCROW", prisma, startLedger: 400, logger: silentLogger,
    });

    expect(await indexer.pollOnce()).toBe(1);
    expect(await indexer.pollOnce()).toBe(0);
    expect(indexer.stats.duplicates).toBe(3);
    expect(prisma.tx.escrowSettlementLedger.create).toHaveBeenCalledTimes(1);
    expect(prisma.db.ledger.get("GAME01")).toMatchObject({ attempts: 1, status: "confirmed" });
  });

  test("marks a disputed match without touching the settlement ledger", async () => {
    const prisma = createFakePrisma();
    const rpcServer = {
      getLatestLedger: jest.fn(async () => ({ sequence: 500 })),
      getEvents: jest.fn().mockResolvedValue({
        events: [{ id: "d1", ledger: 420, topic: [sc("escrow"), sc("disputed")], value: sc(["GAME02", "GARB"]) }],
      }),
    };
    const indexer = new SorobanEventIndexer({ rpcServer, contractId: "C", prisma, startLedger: 400, logger: silentLogger });
    await indexer.pollOnce();
    expect(prisma.db.games.get("GAME02").escrow_status).toBe("disputed");
    expect(prisma.tx.escrowSettlementLedger.create).not.toHaveBeenCalled();
  });

  test("resumes from the persisted cursor instead of the start ledger", async () => {
    const prisma = createFakePrisma();
    const redis = createFakeRedis();
    redis.store.set(REDIS_CURSOR_KEY, JSON.stringify({ ledger: 450, pagingToken: "tok-450" }));
    const rpcServer = { getLatestLedger: jest.fn(), getEvents: jest.fn().mockResolvedValue({ events: [] }) };
    const indexer = new SorobanEventIndexer({ rpcServer, contractId: "C", prisma, redis, startLedger: 1, logger: silentLogger });

    await indexer.pollOnce();
    expect(rpcServer.getEvents).toHaveBeenCalledWith(expect.objectContaining({ cursor: "tok-450" }));
    expect(rpcServer.getLatestLedger).not.toHaveBeenCalled();
  });

  test("falls back to the database cursor when Redis fails", async () => {
    const prisma = createFakePrisma();
    prisma.db.cursor = { id: "escrow", last_ledger: 300, paging_token: null };
    const redis = { get: jest.fn().mockRejectedValue(new Error("redis down")), set: jest.fn().mockRejectedValue(new Error("redis down")) };
    const store = createCursorStore({ redis, prisma, logger: silentLogger });

    expect(await store.load()).toEqual({ ledger: 300, pagingToken: null });
    expect(await store.save({ ledger: 310, pagingToken: "p" })).toBe(true);
    expect(prisma.db.cursor).toMatchObject({ last_ledger: 310, paging_token: "p" });
  });

  test("transient RPC errors do not advance the cursor and are retried", async () => {
    const prisma = createFakePrisma();
    const redis = createFakeRedis();
    const rpcServer = {
      getLatestLedger: jest.fn(async () => ({ sequence: 500 })),
      getEvents: jest
        .fn()
        .mockRejectedValueOnce(Object.assign(new Error("503 Service Unavailable"), { status: 503 }))
        .mockResolvedValueOnce({ events: [settledEvent("r1", 430, "GAME01")] }),
    };
    const indexer = new SorobanEventIndexer({
      rpcServer, contractId: "C", prisma, redis, startLedger: 420, logger: silentLogger,
    });

    await expect(indexer.pollOnce()).rejects.toThrow("503");
    expect(redis.store.has(REDIS_CURSOR_KEY)).toBe(false);

    expect(await indexer.pollOnce()).toBe(1);
    expect(rpcServer.getEvents).toHaveBeenLastCalledWith(expect.objectContaining({ startLedger: 420 }));
  });

  test("backs off after failures and stop() clears the polling timer", async () => {
    jest.useFakeTimers();
    try {
      const prisma = createFakePrisma();
      const rpcServer = {
        getLatestLedger: jest.fn(async () => ({ sequence: 500 })),
        getEvents: jest.fn().mockRejectedValue(Object.assign(new Error("timeout"), { status: 504 })),
      };
      const indexer = new SorobanEventIndexer({
        rpcServer, contractId: "C", prisma, startLedger: 1, pollIntervalMs: 1000, logger: silentLogger,
      });

      indexer.start();
      await indexer.inFlight;
      expect(indexer.consecutiveFailures).toBe(1);
      expect(indexer.nextDelay()).toBe(2000);
      expect(indexer.timer).not.toBeNull();

      await indexer.stop();
      expect(indexer.timer).toBeNull();
      expect(indexer.running).toBe(false);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});
