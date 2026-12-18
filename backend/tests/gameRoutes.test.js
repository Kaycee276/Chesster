const express = require("express");
const request = require("supertest");
const { Keypair } = require("@stellar/stellar-sdk");

jest.mock("../models/gameModel", () => ({
  createGame: jest.fn(),
  joinGame: jest.fn(),
  cancelPendingGame: jest.fn(),
  getGame: jest.fn(),
  getPendingGames: jest.fn(),
  getGameHistory: jest.fn(),
  getHeadToHeadMatches: jest.fn(),
  makeMove: jest.fn(),
  getMoves: jest.fn(),
  resignGame: jest.fn(),
}));

jest.mock("../models/userModel", () => ({
  getLobbyProfiles: jest.fn(),
  findOrCreateByAddress: jest.fn(),
  invalidateProfilesForGame: jest.fn(),
}));

jest.mock("../services/timerService", () => ({
  getTimeControls: jest.fn(() => [{ preset: "rapid", seconds: 600 }]),
  startClock: jest.fn(() => ({ whiteMs: 600000, blackMs: 600000, turn: "white" })),
  getClockState: jest.fn(() => null),
  applyMove: jest.fn(() => ({ whiteMs: 595000, blackMs: 600000, turn: "black" })),
  clearTimer: jest.fn(),
  clearClock: jest.fn(),
}));

jest.mock("../services/escrowService", () => ({
  init: jest.fn(),
  getMatch: jest.fn(),
  createMatch: jest.fn(),
  joinMatch: jest.fn(),
  resolveMatch: jest.fn(),
  DRAW_ADDRESS: "GDRAW",
}));

const gameModel = require("../models/gameModel");
const userModel = require("../models/userModel");
const timerService = require("../services/timerService");
const escrowService = require("../services/escrowService");
const gameRoutes = require("../routes/gameRoutes");
const escrowRoutes = require("../routes/escrowRoutes");
const swaggerUi = require("swagger-ui-express");
const swaggerDocument = require("../docs/swagger.json");

function createIoSpy() {
  const rooms = new Map();
  const to = jest.fn((room) => {
    if (!rooms.has(room)) rooms.set(room, []);
    return {
      emit: jest.fn((event, payload) => {
        rooms.get(room).push({ event, payload });
      }),
    };
  });
  return { io: { to }, rooms };
}

function buildApp(io = createIoSpy().io) {
  const app = express();
  app.use(express.json());
  app.use("/api-docs", swaggerUi.serve, swaggerUi.setup(swaggerDocument));
  app.set("io", io);
  app.use("/api", gameRoutes);
  app.use("/api/escrow", escrowRoutes);
  return app;
}

describe("game and escrow route integration", () => {
  let app;

  beforeEach(() => {
    jest.clearAllMocks();
    userModel.getLobbyProfiles.mockResolvedValue(new Map());
    if (gameRoutes.matchCreationLimiter) {
      gameRoutes.matchCreationLimiter.reset();
    }
    app = buildApp();
  });

  test("POST /api/games creates a game and returns 201", async () => {
    const game = { game_code: "ABCD12", status: "waiting", current_turn: "white" };
    gameModel.createGame.mockResolvedValue(game);

    const response = await request(app)
      .post("/api/games")
      .send({ gameType: "chess", wagerAmount: 25, playerWhiteAddress: "GWHITE" });

    expect(response.status).toBe(201);
    expect(response.body).toEqual({ success: true, data: game });
    expect(gameModel.createGame).toHaveBeenCalledWith("chess", 25, "GWHITE", 600, null, null, 0);
  });

  test("POST /api/games broadcasts a new waiting challenge to the lobby room", async () => {
    const { io, rooms } = createIoSpy();
    const createdGame = {
      game_code: "LOBBY1",
      status: "waiting",
      player_white_address: "GWHITE",
      wager_amount: 25,
      time_control_seconds: 600,
      time_increment_seconds: 5,
      variant: "chess960",
      token_address: null,
      created_at: "2026-12-17T10:00:00.000Z",
    };
    gameModel.createGame.mockResolvedValue(createdGame);

    const response = await request(buildApp(io))
      .post("/api/games")
      .send({ gameType: "chess960", wagerAmount: 25, playerWhiteAddress: "GWHITE" });

    expect(response.status).toBe(201);
    expect(rooms.get("lobby:feed")).toEqual([
      {
        event: "lobby:challenge_created",
        payload: expect.objectContaining({
          gameCode: "LOBBY1",
          creatorAddress: "GWHITE",
          timeControlSeconds: 600,
          timeIncrementSeconds: 5,
          variant: "chess960",
          wagerAmount: 25,
          tokenSymbol: "XLM",
          createdAt: "2026-12-17T10:00:00.000Z",
        }),
      },
    ]);
  });

  test("POST /api/games/:gameCode/join emits an update when game becomes active", async () => {
    const { io, rooms } = createIoSpy();
    gameModel.joinGame.mockResolvedValue({
      game_code: "ABCD12",
      status: "active",
      current_turn: "white",
      time_control_seconds: 300,
      time_increment_seconds: 2,
    });

    const response = await request(buildApp(io))
      .post("/api/games/ABCD12/join")
      .send({ playerColor: "black", playerAddress: "GBLACK" });

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.data.clock).toEqual({ whiteMs: 600000, blackMs: 600000, turn: "white" });
    expect(timerService.startClock).toHaveBeenCalledWith("ABCD12", {
      preset: undefined,
      baseSeconds: 300,
      incrementSeconds: 2,
      turn: "white",
    });
    expect(rooms.get("ABCD12")).toEqual([
      expect.objectContaining({ event: "game-update" }),
    ]);
    expect(rooms.get("lobby:feed")).toEqual([
      {
        event: "lobby:challenge_removed",
        payload: { gameCode: "ABCD12", reason: "matched" },
      },
      {
        event: "lobby:challenge_matched",
        payload: { gameCode: "ABCD12", matchedBy: "GBLACK" },
      },
    ]);
  });

  test("POST /api/games/:gameCode/join returns 409 when the challenge was already taken", async () => {
    const error = new Error("Player color already taken");
    error.statusCode = 409;
    gameModel.joinGame.mockRejectedValue(error);

    const response = await request(app)
      .post("/api/games/ABCD12/join")
      .send({ playerColor: "black", playerAddress: "GBLACK" });

    expect(response.status).toBe(409);
    expect(response.body).toEqual({ success: false, error: "Player color already taken" });
  });

  test("GET /api/games/pending returns enriched open challenge payloads", async () => {
    gameModel.getPendingGames.mockResolvedValue([
      {
        game_code: "OPEN01",
        player_white_address: "GWHITE",
        wager_amount: 0,
        time_control_seconds: 180,
        time_increment_seconds: 2,
        variant: "three_check",
        token_address: null,
        created_at: "2026-12-17T10:00:00.000Z",
      },
    ]);
    userModel.getLobbyProfiles.mockResolvedValue(
      new Map([["GWHITE", { username: "Alice", elo_rating: 1640 }]]),
    );

    const response = await request(app).get("/api/games/pending");

    expect(response.status).toBe(200);
    expect(userModel.getLobbyProfiles).toHaveBeenCalledWith(["GWHITE"]);
    expect(response.body).toEqual({
      success: true,
      data: [
        {
          gameCode: "OPEN01",
          creatorAddress: "GWHITE",
          creatorUsername: "Alice",
          creatorElo: 1640,
          timeControlSeconds: 180,
          timeIncrementSeconds: 2,
          variant: "three_check",
          wagerAmount: 0,
          tokenAddress: null,
          tokenSymbol: "XLM",
          createdAt: "2026-12-17T10:00:00.000Z",
        },
      ],
    });
  });

  test("POST /api/games/:gameCode/cancel cancels the creator's challenge and removes it from the feed", async () => {
    const { io, rooms } = createIoSpy();
    gameModel.cancelPendingGame.mockResolvedValue({
      game_code: "OPEN01",
      status: "cancelled",
    });

    const response = await request(buildApp(io))
      .post("/api/games/OPEN01/cancel")
      .send({ playerAddress: "GWHITE" });

    expect(response.status).toBe(200);
    expect(gameModel.cancelPendingGame).toHaveBeenCalledWith("OPEN01", "GWHITE");
    expect(response.body).toEqual({
      success: true,
      data: { game_code: "OPEN01", status: "cancelled" },
    });
    expect(rooms.get("lobby:feed")).toEqual([
      {
        event: "lobby:challenge_removed",
        payload: { gameCode: "OPEN01", reason: "cancelled" },
      },
    ]);
  });

  test.each([
    ["forbidden cancellation", 403, "Only the challenge creator can cancel it"],
    ["missing challenge", 404, "Game not found"],
    ["stale challenge", 409, "Challenge is no longer available"],
  ])("POST /api/games/:gameCode/cancel returns %i for %s", async (_label, status, message) => {
    const error = new Error(message);
    error.statusCode = status;
    gameModel.cancelPendingGame.mockRejectedValue(error);

    const response = await request(app)
      .post("/api/games/OPEN01/cancel")
      .send({ playerAddress: "GOTHER" });

    expect(response.status).toBe(status);
    expect(response.body).toEqual({ success: false, error: message });
  });

  test("GET /api/games/:gameCode returns 404 for missing games", async () => {
    gameModel.getGame.mockRejectedValue(new Error("Game not found"));

    const response = await request(app).get("/api/games/MISSING");

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ success: false, error: "Game not found" });
  });

  test("POST /api/games/:gameCode/move returns validation errors without mutating clocks", async () => {
    gameModel.getGame.mockResolvedValue({ current_turn: "white" });
    gameModel.makeMove.mockRejectedValue(new Error("Illegal move"));

    const response = await request(app)
      .post("/api/games/ABCD12/move")
      .send({ from: [6, 4], to: [3, 4] });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe("Illegal move");
    expect(timerService.applyMove).not.toHaveBeenCalled();
  });

  test("GET /api/escrow/:gameCode returns on-chain escrow state", async () => {
    escrowService.getMatch.mockResolvedValue({ gameCode: "ABCD12", status: 1 });

    const response = await request(app).get("/api/escrow/ABCD12");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true, data: { gameCode: "ABCD12", status: 1 } });
  });

  test("POST /api/escrow/create rejects missing required fields", async () => {
    const keypair = Keypair.random();
    const timestamp = Date.now();
    const payload = { gameCode: "ABCD12" };
    const message = `POST:/api/escrow/create:${timestamp}:${JSON.stringify(payload)}`;
    const signature = Buffer.from(keypair.sign(Buffer.from(message))).toString("base64");

    const response = await request(app)
      .post("/api/escrow/create")
      .set("x-signature", signature)
      .set("x-timestamp", String(timestamp))
      .set("x-public-key", keypair.publicKey())
      .send(payload);

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
    expect(escrowService.createMatch).not.toHaveBeenCalled();
  });

  test("POST /api/escrow/resolve maps draw to the contract draw address", async () => {
    escrowService.resolveMatch.mockResolvedValue({ hash: "tx1", blockNumber: 12 });

    const response = await request(app)
      .post("/api/escrow/resolve")
      .send({ gameCode: "ABCD12", winner: "draw" });

    expect(response.status).toBe(200);
    expect(escrowService.resolveMatch).toHaveBeenCalledWith("ABCD12", "GDRAW");
    expect(response.body).toMatchObject({ success: true, txHash: "tx1", blockNumber: 12 });
  });

  test.each([
    [{ winner: "draw" }, /gameCode/],
    [{ gameCode: "", winner: "draw" }, /gameCode/],
    [{ gameCode: "BAD CODE!", winner: "draw" }, /gameCode/],
    [{ gameCode: "A".repeat(33), winner: "draw" }, /gameCode/],
  ])("POST /api/escrow/resolve rejects invalid gameCode payload %j", async (body, pattern) => {
    const response = await request(app).post("/api/escrow/resolve").send(body);

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
    expect(response.body.error).toMatch(pattern);
    expect(response.body.details.length).toBeGreaterThan(0);
    expect(escrowService.resolveMatch).not.toHaveBeenCalled();
  });

  test.each(["not-an-address", "GBELXTVUSO745", "gbelxtvuso745sbil6oine3fr3yb4btxkol5by7lk6gc5aoqjczovmbx"])(
    "POST /api/escrow/resolve rejects invalid winner %s",
    async (winner) => {
      const response = await request(app)
        .post("/api/escrow/resolve")
        .send({ gameCode: "ABCD12", winner });

      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
      expect(response.body.error).toMatch(/winner/);
      expect(escrowService.resolveMatch).not.toHaveBeenCalled();
    }
  );

  test("POST /api/escrow/resolve accepts a Stellar winner address", async () => {
    const winner = "GBELXTVUSO745SBIL6OINE3FR3YB4BTXKOL5BY7LK6GC5AOQJCZOVMBX";
    escrowService.resolveMatch.mockResolvedValue({ hash: "tx2", blockNumber: 13 });

    const response = await request(app)
      .post("/api/escrow/resolve")
      .send({ gameCode: "  ABCD12  ", winner });

    expect(response.status).toBe(200);
    expect(escrowService.resolveMatch).toHaveBeenCalledWith("ABCD12", winner);
  });

  test.each([null, ""])("POST /api/escrow/resolve maps %p to the contract draw address", async (winner) => {
    escrowService.resolveMatch.mockResolvedValue({ hash: "tx3", blockNumber: 14 });

    const response = await request(app)
      .post("/api/escrow/resolve")
      .send({ gameCode: "ABCD12", winner });

    expect(response.status).toBe(200);
    expect(escrowService.resolveMatch).toHaveBeenCalledWith("ABCD12", "GDRAW");
  });

  test("POST /api/games enforces rate limiting after 5 match creations per IP (Issue #151)", async () => {
    const game = { game_code: "RATE12", status: "waiting", current_turn: "white" };
    gameModel.createGame.mockResolvedValue(game);

    for (let i = 0; i < 5; i++) {
      const res = await request(app)
        .post("/api/games")
        .send({ gameType: "chess", wagerAmount: 10, playerWhiteAddress: "GWHITE" });
      expect(res.status).toBe(201);
      expect(res.headers["x-ratelimit-limit"]).toBe("5");
      expect(res.headers["x-ratelimit-remaining"]).toBe(String(4 - i));
    }

    const blockedRes = await request(app)
      .post("/api/games")
      .send({ gameType: "chess", wagerAmount: 10, playerWhiteAddress: "GWHITE" });

    expect(blockedRes.status).toBe(429);
    expect(blockedRes.body).toEqual({
      success: false,
      error: "Too many matches created from this IP, please try again after an hour.",
    });
    expect(blockedRes.headers["retry-after"]).toBeDefined();
    expect(blockedRes.headers["x-ratelimit-remaining"]).toBe("0");
  });

  test("GET /api-docs/ serves interactive Swagger API documentation (Issue #152)", async () => {
    const response = await request(app).get("/api-docs/");
    expect(response.status).toBe(200);
    expect(response.text).toContain("Swagger UI");
  });

  test("GET /api/games returns game history and pagination metadata", async () => {
    gameModel.getGameHistory.mockResolvedValue({
      data: [{ id: 1, game_code: "GAME1" }],
      pagination: {
        page: 1,
        pageSize: 20,
        total: 1,
        totalPages: 1,
        hasNextPage: false,
        hasPreviousPage: false,
      },
    });

    const response = await request(app).get(
      "/api/games?page=1&pageSize=20&sortBy=created_at&sortOrder=desc"
    );

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.data).toHaveLength(1);
    expect(response.body.pagination.page).toBe(1);
    expect(gameModel.getGameHistory).toHaveBeenCalledWith(
      expect.objectContaining({
        page: "1",
        pageSize: "20",
        sortBy: "created_at",
        sortOrder: "desc",
      })
    );
  });

  test("GET /api/games returns 400 when input validation fails in getGameHistory", async () => {
    gameModel.getGameHistory.mockRejectedValue(
      new Error("Invalid sortBy column: 'malicious_field'")
    );

    const response = await request(app).get("/api/games?sortBy=malicious_field");

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      success: false,
      error: "Invalid sortBy column: 'malicious_field'",
    });
  });

  test("GET /api/games accepts cursor parameter and returns nextCursor and hasMore", async () => {
    gameModel.getGameHistory.mockResolvedValue({
      data: [{ id: "game-uuid-2", game_code: "GAME2" }],
      nextCursor: "game-uuid-2",
      hasMore: true,
      pagination: {
        page: 1,
        pageSize: 1,
        total: 10,
        totalPages: 10,
        hasNextPage: true,
        hasPreviousPage: true,
      },
    });

    const response = await request(app).get("/api/games?cursor=game-uuid-1&pageSize=1");

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.nextCursor).toBe("game-uuid-2");
    expect(response.body.hasMore).toBe(true);
    expect(gameModel.getGameHistory).toHaveBeenCalledWith(
      expect.objectContaining({
        cursor: "game-uuid-1",
        pageSize: "1",
      })
    );
  });
});

describe("GET /api/games/:gameCode/pgn (Issue #463)", () => {
  const replayService = require("../services/replayService");
  const chessEngine = require("../services/chessEngine");

  afterEach(() => jest.restoreAllMocks());

  test("exports annotated PGN with clock comments and rating tags", async () => {
    const start = Date.parse("2026-03-01T12:00:00.000Z");
    const afterE4 = chessEngine.makeMove(chessEngine.initBoard(), [6, 4], [4, 4]);
    gameModel.getGame.mockResolvedValue({
      id: "game-1",
      game_code: "ABCD12",
      status: "finished",
      winner: "black",
      end_reason: "time",
      player_white_address: "GWHITE",
      player_black_address: "GBLACK",
      time_control_seconds: 60,
      time_increment_seconds: 1,
      game_started_at: new Date(start).toISOString(),
    });
    gameModel.getMoves.mockResolvedValue([{
      move_number: 1,
      player: "white",
      from_position: [6, 4],
      to_position: [4, 4],
      piece: "P",
      board_state_after: afterE4,
      created_at: new Date(start + 4000).toISOString(),
    }]);
    jest.spyOn(replayService, "fetchPlayerRatings").mockResolvedValue({ white: 1200, black: 1300 });

    const response = await request(buildApp()).get("/api/games/ABCD12/pgn");

    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("application/x-chess-pgn");
    expect(response.headers["content-disposition"]).toMatch(/attachment;\s*filename="chesster-.*\.pgn"/);
    expect(response.text).toContain('[WhiteElo "1200"]');
    expect(response.text).toContain('[TimeControl "60+1"]');
    expect(response.text).toContain('[Termination "time forfeit"]');
    expect(response.text).toContain("1. e4 { [%clk 0:00:57] } 0-1");
  });

  test("generates sanitized filename and content-disposition header (Issue #791)", async () => {
    gameModel.getGame.mockResolvedValue({
      id: "game-2",
      game_code: "XYZ999",
      status: "finished",
      whitePlayer: { username: 'alice"; --\r\nmalicious' },
      blackPlayer: { username: "bob/hack" },
      createdAt: "2026-11-23T12:00:00.000Z",
    });
    gameModel.getMoves.mockResolvedValue([]);
    jest.spyOn(replayService, "fetchPlayerRatings").mockResolvedValue({ white: 1500, black: 1500 });

    const response = await request(buildApp()).get("/api/games/XYZ999/pgn");

    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toBe("application/x-chess-pgn; charset=utf-8");
    expect(response.headers["content-disposition"]).toBe(
      'attachment; filename="chesster-alice_______malicious-vs-bob_hack-2026-11-23.pgn"'
    );
  });

  test("GET /api/games/h2h returns symmetric rivalry stats and rejects invalid params", async () => {
    const app = buildApp();

    const missing = await request(app).get("/api/games/h2h?playerA=GALICE");
    expect(missing.status).toBe(400);

    const same = await request(app).get("/api/games/h2h?playerA=GALICE&playerB=GALICE");
    expect(same.status).toBe(400);

    const sampleMatches = [
      {
        id: "1",
        game_code: "G1",
        player_white_address: "GALICE",
        player_black_address: "GBOB",
        winner: "white",
        is_draw: false,
        wager_amount: 50,
        move_count: 40,
        ended_at: "2026-12-10T12:00:00Z",
      },
      {
        id: "2",
        game_code: "G2",
        player_white_address: "GBOB",
        player_black_address: "GALICE",
        winner: "black",
        is_draw: false,
        wager_amount: 25,
        move_count: 30,
        ended_at: "2026-12-09T12:00:00Z",
      },
      {
        id: "3",
        game_code: "G3",
        player_white_address: "GALICE",
        player_black_address: "GBOB",
        winner: "draw",
        is_draw: true,
        wager_amount: 100,
        move_count: 60,
        ended_at: "2026-12-08T12:00:00Z",
      },
      {
        id: "4",
        game_code: "G4",
        player_white_address: "GBOB",
        player_black_address: "GALICE",
        winner: "white",
        is_draw: false,
        wager_amount: 10,
        move_count: 20,
        ended_at: "2026-12-07T12:00:00Z",
      },
    ];
    gameModel.getHeadToHeadMatches.mockResolvedValue({
      matches: sampleMatches,
      recentMatches: sampleMatches,
    });

    const resAB = await request(app).get("/api/games/h2h?playerA=GALICE&playerB=GBOB&limit=2");
    expect(resAB.status).toBe(200);
    expect(resAB.body.data).toMatchObject({
      playerA: "GALICE",
      playerB: "GBOB",
      totalGames: 4,
      playerAWins: 2,
      playerBWins: 1,
      draws: 1,
      playerAAsWhiteWins: 1,
      playerAAsBlackWins: 1,
      netWagerDeltaPlayerA: 65,
      currentStreak: { player: "GALICE", count: 2 },
    });
    expect(resAB.body.data.recentMatches).toHaveLength(2);

    const resBA = await request(app).get("/api/games/h2h?playerA=GBOB&playerB=GALICE&limit=2");
    expect(resBA.status).toBe(200);
    expect(resBA.body.data.playerAWins).toBe(resAB.body.data.playerBWins);
    expect(resBA.body.data.playerBWins).toBe(resAB.body.data.playerAWins);
    expect(resBA.body.data.netWagerDeltaPlayerA).toBe(-resAB.body.data.netWagerDeltaPlayerA);
  });
});
