/**
 * Socket.IO concurrency integration tests.
 *
 * Boots the real server.js on an ephemeral port and drives it with
 * socket.io-client. Only persistence, post-game side effects and flood limiting
 * are replaced, so the handlers, gameModel, moveAuthority and grace timers under test are the
 * ones that run in production.
 */

jest.mock("../config/supabase", () => {
  const tables = new Map();
  const rows = (name) => {
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name);
  };
  const copy = (value) => (value === undefined ? value : JSON.parse(JSON.stringify(value)));

  function from(table) {
    const filters = [];
    let action = "select";
    let values = null;

    const matches = () => rows(table).filter((row) => filters.every(([column, value]) => (row[column] ?? null) === value));
    const run = () => {
      if (action === "insert") {
        const inserted = [].concat(values).map((value) => ({ ...copy(value) }));
        rows(table).push(...inserted);
        return inserted;
      }
      const found = matches();
      if (action === "update") found.forEach((row) => Object.assign(row, copy(values)));
      return found;
    };
    // Resolve on a later turn of the event loop, as a network round trip would.
    // This is what lets overlapping handlers interleave.
    const respond = (shape) => new Promise((resolve) => setImmediate(() => resolve(shape(copy(run())))));

    const builder = {
      select: () => builder,
      order: () => builder,
      limit: () => builder,
      eq: (column, value) => (filters.push([column, value]), builder),
      is: (column, value) => (filters.push([column, value]), builder),
      update: (next) => ((action = "update"), (values = next), builder),
      insert: (next) => ((action = "insert"), (values = next), builder),
      single: () => respond((data) => (data.length ? { data: data[0], error: null } : { data: null, error: { message: "No rows" } })),
      maybeSingle: () => respond((data) => ({ data: data[0] || null, error: null })),
      then: (resolve, reject) => respond((data) => ({ data, error: null })).then(resolve, reject),
    };
    return builder;
  }

  return { from, __rows: rows, __reset: () => tables.clear() };
});

jest.mock("../models/userModel", () => ({ invalidateProfilesForGame: jest.fn().mockResolvedValue(undefined) }));
jest.mock("../services/antiCheatService", () => ({
  recordMove: jest.fn().mockResolvedValue(undefined),
  logMoveBurst: jest.fn(),
  inspectGameSession: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../services/leaderboardService", () => ({ syncPlayerStats: jest.fn().mockResolvedValue(undefined) }));

// Every test client shares one loopback IP, so the per-IP flood limits (covered
// by their own suites) would silently drop events partway through this file.
jest.mock("../middleware/socketRateLimiter", () => ({
  ...jest.requireActual("../middleware/socketRateLimiter"),
  createSocketRateLimiter: () => (_req, _res, next) => next(),
  createSocketEventGuard: () => ({ forSocket: () => (_packet, next) => next() }),
}));

const jwt = require("jsonwebtoken");
const { io: Client } = require("socket.io-client");
const supabase = require("../config/supabase");
const chessEngine = require("../services/chessEngine");
const timerService = require("../services/timerService");
const sessionService = require("../services/sessionService");
const { JWT_SECRET } = require("../middleware/authMiddleware");
const { clearMoveTimingState, clearPremoves, MOVE_BURST_MIN_DELTA_MS } = require("../socket/moveAuthority");
const { server, app } = require("../server");

const WHITE = "GWHITE_CONCURRENCY_PLAYER";
const BLACK = "GBLACK_CONCURRENCY_PLAYER";
const GRACE_MS = 250;
const E2 = [6, 4];
const E4 = [4, 4];
const E7 = [1, 4];
const E5 = [3, 4];

const tokenFor = (address) => jwt.sign({ sub: address, address }, JWT_SECRET, { expiresIn: "5m" });
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const next = (socket, event) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, onEvent);
      reject(new Error(`Timed out waiting for "${event}"`));
    }, 3000);
    function onEvent(payload) {
      clearTimeout(timer);
      resolve(payload);
    }
    socket.once(event, onEvent);
  });

const emitWithAck = (socket, event, payload) => socket.timeout(3000).emitWithAck(event, payload);

/** Collect every payload of `event` so tests can assert on exact counts. */
function record(socket, event) {
  const received = [];
  socket.on(event, (payload) => received.push(payload));
  return received;
}

describe("Socket.IO concurrency", () => {
  let url;
  let gameCode;
  let gameNumber = 0;
  const clients = [];
  const startGrace = sessionService.startDisconnectionGrace.bind(sessionService);

  const storedGame = () => supabase.__rows("games").find((game) => game.game_code === gameCode);
  const storedMoves = () => supabase.__rows("moves");

  async function connect() {
    const socket = Client(url, { transports: ["websocket"], reconnection: false, forceNew: true });
    clients.push(socket);
    await next(socket, "connect");
    return socket;
  }

  async function join(address, playerColor) {
    const socket = await connect();
    await emitWithAck(socket, "join-game", { gameCode, playerColor, token: tokenFor(address) });
    return socket;
  }

  async function joinBoth() {
    return [await join(WHITE, "white"), await join(BLACK, "black")];
  }

  async function disconnect(socket, opponent) {
    const notified = next(opponent, "OPPONENT_DISCONNECTED");
    socket.disconnect();
    return notified;
  }

  beforeAll(async () => {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${server.address().port}`;
  });

  beforeEach(() => {
    jest.spyOn(console, "log").mockImplementation(() => {});
    supabase.__reset();
    gameCode = `RACE${(gameNumber += 1)}`;
    supabase.__rows("games").push({
      id: `game-${gameNumber}`,
      game_code: gameCode,
      status: "active",
      current_turn: "white",
      board_state: chessEngine.initBoard(),
      move_count: 0,
      player_white_address: WHITE,
      player_black_address: BLACK,
      wager_amount: null,
    });
    timerService.startClock(gameCode);
    // The real 60 second grace period, shortened.
    jest.spyOn(sessionService, "startDisconnectionGrace").mockImplementation((id, player, opponent, options) =>
      startGrace(id, player, opponent, { ...options, graceMs: GRACE_MS }));
  });

  afterEach(async () => {
    const serverIo = app.get("io");
    for (const client of clients.splice(0)) client.disconnect();
    while (serverIo.sockets.sockets.size) await delay(5);
    // Let disconnect handlers finish their reads before clearing their timers.
    await delay(20);
    for (const address of [WHITE, BLACK]) sessionService.cancelDisconnectionGrace(gameCode, address);
    for (const color of ["white", "black"]) timerService.cancelReconnectGrace(gameCode, color);
    timerService.clearTimer(gameCode);
    timerService.clearClock(gameCode);
    clearMoveTimingState(gameCode);
    await clearPremoves({ redis: null }, gameCode);
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await new Promise((resolve) => app.get("io").close(resolve));
  });

  describe("simultaneous moves", () => {
    test.each([
      ["from one socket", async () => { const white = await join(WHITE, "white"); return [white, white]; }],
      ["from two tabs of the same player", async () => [await join(WHITE, "white"), await join(WHITE, "white")]],
    ])("applies a duplicated move once when sent %s", async (_label, connectPair) => {
      const [first, second] = await connectPair();
      const rejections = [...new Set([first, second])].map((socket) => record(socket, "move-rejected"));
      const rejected = Promise.race([next(first, "move-rejected"), next(second, "move-rejected")]);
      const move = { gameCode, from: E2, to: E4 };

      first.emit("make-move", move);
      second.emit("make-move", move);

      expect(await rejected).toMatchObject({ gameCode, reason: "not-your-turn" });
      await delay(50);
      expect(rejections.flat()).toHaveLength(1);
      expect(storedMoves()).toHaveLength(1);
      expect(storedGame()).toMatchObject({ current_turn: "black", move_count: 1 });
      expect(storedGame().board_state[4][4]).toBe("P");
    });

    test("rejects an out-of-turn move racing a legal one without corrupting the turn", async () => {
      const [white, black] = await joinBoth();
      const rejected = next(black, "move-rejected");
      const updated = next(white, "game-update");

      white.emit("make-move", { gameCode, from: E2, to: E4 });
      black.emit("make-move", { gameCode, from: E7, to: E5 });

      // Arrival order across sockets is not guaranteed, so black's move is
      // either rejected as early or accepted after white's.
      const outcome = await Promise.race([rejected, next(black, "game-update").then(() => delay(100).then(() => null))]);
      await updated;
      await delay(50);
      const moves = storedMoves();
      expect(moves.map((move) => move.player)).toEqual(outcome ? ["white"] : ["white", "black"]);
      expect(moves.map((move) => move.move_number)).toEqual(moves.map((_move, index) => index + 1));
      expect(storedGame().current_turn).toBe(outcome ? "black" : "white");
    });

    test("keeps accepting moves after a rejected one", async () => {
      const [white, black] = await joinBoth();
      const rejected = next(white, "move-rejected");
      white.emit("make-move", { gameCode, from: E2, to: [0, 0] });
      expect(await rejected).toMatchObject({ reason: "invalid-move" });

      const afterWhite = next(black, "game-update");
      white.emit("make-move", { gameCode, from: E2, to: E4 });
      await afterWhite;
      await delay(MOVE_BURST_MIN_DELTA_MS + 10);
      const afterBlack = next(white, "game-update");
      black.emit("make-move", { gameCode, from: E7, to: E5 });

      expect(await afterBlack).toMatchObject({ current_turn: "white" });
      expect(storedMoves()).toHaveLength(2);
    });
  });

  describe("disconnect grace period", () => {
    test.each([
      ["join-game", (socket) => emitWithAck(socket, "join-game", { gameCode, playerColor: "black", token: tokenFor(BLACK) })],
      ["reconnect_game", async (socket) => {
        const response = await emitWithAck(socket, "reconnect_game", { gameId: gameCode, walletAddress: BLACK, token: tokenFor(BLACK) });
        expect(response).toEqual({ error: null, data: { success: true, gameId: gameCode, playerColor: "black" } });
      }],
    ])("cancels the forfeit when the player returns in time via %s", async (_label, reconnect) => {
      const [white, black] = await joinBoth();
      expect(await disconnect(black, white)).toMatchObject({ playerAddress: BLACK });
      const restored = next(white, "OPPONENT_RECONNECTED");

      await reconnect(await connect());

      expect(await restored).toEqual({ gameId: gameCode, playerAddress: BLACK });
      await delay(GRACE_MS * 2);
      expect(storedGame().status).toBe("active");
      expect(sessionService.getDisconnectionGraceStatus(gameCode, BLACK).active).toBe(false);
    });

    test("forfeits after expiry and refuses a late reconnect", async () => {
      const [white, black] = await joinBoth();
      const gameOver = next(white, "game_over");
      await disconnect(black, white);

      expect(await gameOver).toEqual({ gameCode, winner: "black", reason: "abandonment" });
      expect(storedGame()).toMatchObject({ status: "finished", winner: "white", end_reason: "disconnect" });

      const late = await connect();
      const response = await emitWithAck(late, "reconnect_game", { gameId: gameCode, walletAddress: BLACK, token: tokenFor(BLACK) });
      expect(response.error).toBe("Cannot reconnect to finished game");
      expect(storedGame()).toMatchObject({ status: "finished", winner: "white" });
    });

    test("ignores the stale disconnect of a socket that was already replaced", async () => {
      const white = await join(WHITE, "white");
      const staleBlack = await join(BLACK, "black");
      await join(BLACK, "black");
      const disconnected = record(white, "OPPONENT_DISCONNECTED");

      staleBlack.disconnect();
      await delay(GRACE_MS * 2);

      expect(disconnected).toEqual([]);
      expect(storedGame().status).toBe("active");
    });
  });

  describe("premoves", () => {
    test("commits a registered premove right after the opponent's move", async () => {
      const [white, black] = await joinBoth();
      expect(await emitWithAck(black, "register_premove", { gameCode, from: "e7", to: "e5" })).toEqual({ ok: true });
      const updates = record(white, "game-update");

      white.emit("make-move", { gameCode, from: E2, to: E4 });

      while (updates.length < 2) await next(white, "game-update");
      expect(updates.map((game) => game.current_turn)).toEqual(["black", "white"]);
      expect(storedMoves().map((move) => [move.player, move.move_number])).toEqual([["white", 1], ["black", 2]]);
      expect(storedGame().board_state[3][4]).toBe("p");
    });

    test("discards an illegal premove without touching game state", async () => {
      const [white, black] = await joinBoth();
      // e7-e4 jumps three squares, so it cannot be played on any board.
      await emitWithAck(black, "register_premove", { gameCode, from: "e7", to: "e4" });
      const cancelled = next(black, "premove_cancelled");

      white.emit("make-move", { gameCode, from: E2, to: E4 });

      expect(await cancelled).toMatchObject({ gameCode, color: "black" });
      expect(storedMoves()).toHaveLength(1);
      expect(storedGame()).toMatchObject({ current_turn: "black", move_count: 1 });
    });

    test("does not replay a premove when the triggering move is duplicated", async () => {
      const [white, black] = await joinBoth();
      await emitWithAck(black, "register_premove", { gameCode, from: "e7", to: "e5" });
      const rejected = next(white, "move-rejected");

      white.emit("make-move", { gameCode, from: E2, to: E4 });
      white.emit("make-move", { gameCode, from: E2, to: E4 });
      await rejected;
      await delay(50);

      expect(storedMoves().map((move) => move.move_number)).toEqual([1, 2]);
      expect(storedGame()).toMatchObject({ current_turn: "white", move_count: 2 });
    });
  });
});
