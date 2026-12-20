require("dotenv").config();
const { validateEnv } = require("./config/envValidator");
validateEnv();

const express = require("express");
const path = require("path");
const cors = require("cors");
const helmet = require("helmet");
const http = require("http");
const { Server } = require("socket.io");
const jwt = require("jsonwebtoken");
const gameRoutes = require("./routes/gameRoutes");
const escrowRoutes = require("./routes/escrowRoutes");
const authRoutes = require("./routes/authRoutes");
const webhookRoutes = require("./routes/webhookRoutes");
const botRoutes = require("./routes/botRoutes");
const healthRoutes = require("./routes/healthRoutes");
const referralRoutes = require("./routes/referralRoutes");
const puzzleRoutes = require("./routes/puzzleRoutes");
const tournamentRoutes = require("./routes/tournamentRoutes");
const endgameRoutes = require("./routes/endgameRoutes");
const studyRoutes = require("./routes/studyRoutes");
const achievementRoutes = require("./routes/achievementRoutes");
const metricsRoutes = require("./routes/metricsRoutes");
const chessEngine = require("./services/chessEngine");
const timerService = require("./services/timerService");
const antiCheatService = require("./services/antiCheatService");
const sessionService = require("./services/sessionService");
const cronService = require("./services/cronService");
const eventConsumer = require("./workers/eventConsumer");
const supabase = require("./config/supabase");
const logger = require("./utils/logger");
const { correlationMiddleware } = require("./middleware/correlationId");
const { errorHandler, installGlobalHandlers } = require("./middleware/errorHandler");
const { enforceHttps, enforceSecureSocket } = require("./middleware/enforceHttps");
const gameModel = require("./models/gameModel");
const {
  verifySocketToken,
  resolvePlayerColor,
  authorizeMove,
  runSerializedMove,
  handleDisconnect,
  handleReconnect,
  reconcileGameState,
  registerPremove,
  checkMoveTiming,
  recordMoveCompleted,
  clearMoveTimingState,
  queuePremove,
  cancelPremove,
  clearPremoves,
  getQueuedPremove,
  tryExecutePremove,
  PREMOVE_CANCELLED,
} = require("./socket/moveAuthority");
const gameController = require("./controllers/gameController");
const { createRateLimiter } = require("./middleware/rateLimiter");
const { sanitizeInput } = require("./middleware/sanitizeInput");
const {
  moderateMessage,
  checkSlowMode,
  enforceChatRateLimit,
  clearChatRateLimit,
  canSpectatorSendMessage,
} = require("./services/chatService");
const { JWT_SECRET } = require("./middleware/authMiddleware");
const { createSocketRateLimiter, createSocketEventGuard } = require("./middleware/socketRateLimiter");
const {
  csrfProtection,
  generateSignedToken,
  setCsrfCookie,
} = require("./middleware/csrfMiddleware");
const { fetchMetadataPolicy } = require("./middleware/fetchMetadata");
const {
  validateSocketPayload,
  JoinRoomPayload,
  LeaveGameSchema,
  SpectatorReactionSchema,
  ReconnectGameSchema,
  ReconcileStateSchema,
  RequestRematchSchema,
  SendChatSchema,
  SpectatorMessageSchema,
  RegisterPremoveSchema,
  CancelPremoveSchema,
} = require("./validators/socketSchemas");
const swaggerUi = require("swagger-ui-express");
const YAML = require("js-yaml");
const swaggerDocument = YAML.load(path.join(__dirname, "docs/openapi.yaml"));

const app = express();
const server = http.createServer(app);

// CORS_ORIGIN is "*" or a comma-separated list of origins (the same list the
// wallet auth service accepts), e.g. "https://chesster.izuaba.xyz,https://chesster-lovat.vercel.app".
const CORS_ORIGIN = process.env.CORS_ORIGIN || "*";
const corsOrigins = CORS_ORIGIN.split(",").map((origin) => origin.trim()).filter(Boolean);
const corsOrigin = corsOrigins.includes("*") ? true : corsOrigins;

const io = new Server(server, {
  cors: {
    origin: corsOrigin,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
  },
});

let createAdapter;
try {
  createAdapter = require("@socket.io/redis-adapter").createAdapter;
} catch (e) {
  createAdapter = null;
}
const { getPubSubClients, getRedisClient } = require("./config/redis");

const { pubClient, subClient } = getPubSubClients();
if (createAdapter && pubClient && subClient) {
  io.adapter(createAdapter(pubClient, subClient));
  console.log("Socket.io Redis adapter connected");
}

// Rate limit WebSocket handshake/connection attempts per IP to prevent
// connection flooding before allocation, using Redis and an LRU fallback (#657).
const socketHandshakeLimiter = createSocketRateLimiter({
  windowMs: 60 * 1000,
  max: 30,
});
io.engine.use(socketHandshakeLimiter);

// Sliding-window per-wallet/per-IP event flood protection (Issue #861).
const socketEventGuard = createSocketEventGuard({
  redis: getRedisClient,
  onFloodDisconnect: metricsRoutes.recordSocketFloodDisconnect,
  onEventThrottled: metricsRoutes.recordSocketEventThrottled,
});

const PORT = process.env.PORT || 3001;

// Trust the TLS-terminating proxy (Render/Nginx/LB) so req.protocol and the
// X-Forwarded-Proto header can be used to enforce HTTPS in production.
app.set("trust proxy", 1);

// Redirect HTTP to HTTPS and emit HSTS in production (Issue #143). Registered
// first so no downstream handler processes an insecure request.
app.use(enforceHttps);

// Reject insecure (non-wss) WebSocket handshakes in production (Issue #143).
io.use(enforceSecureSocket());
// Strict Content Security Policy via Helmet (Issue #325 & Issue #444)
const { createCspMiddleware } = require("./middleware/securityHeaders");
app.use(createCspMiddleware());

// Apply structured logging middleware
app.use(correlationMiddleware);
    app.use(logger.requestMiddleware());

app.use(
  cors({
    origin: corsOrigin,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    credentials: true,
  })
);
// Webhook ingress is server-to-server: it needs the raw body for HMAC verification
// and cannot carry CSRF tokens, so it is mounted ahead of the JSON/CSRF middleware
// and authenticated by signature instead (Issue #581).
app.use(
  "/api/webhooks",
  createRateLimiter({
    windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000,
    max: Number(process.env.RATE_LIMIT_MAX) || 300,
  }),
  webhookRoutes
);
// Escrow requests must be JSON and at most 64kb (Issue #911). This has to precede
// the global parser below, which would otherwise apply its own larger limit.
app.use("/api/escrow", ...escrowRoutes.requestGuards);
app.use(express.json());
app.use(fetchMetadataPolicy);
app.use(csrfProtection);

app.get("/api/csrf-token", (req, res) => {
  const token = req.csrfToken || generateSignedToken();
  setCsrfCookie(res, token);
  res.json({ success: true, token, csrfToken: token });
});

// Swagger API documentation (Issue #152)
const swaggerOptions = {
  customSiteTitle: swaggerDocument?.info?.title || "Chesster Platform REST API",
};
app.use("/api-docs", swaggerUi.serve, swaggerUi.setup(swaggerDocument, swaggerOptions));
app.use("/api/docs", swaggerUi.serve, swaggerUi.setup(swaggerDocument, swaggerOptions));

// Security middleware: strip/reject malicious input before it reaches any route
// handler, and rate-limit the API surface to blunt brute-forcing and DoS.
app.use(sanitizeInput);

const apiLimiter = createRateLimiter({
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000,
  max: Number(process.env.RATE_LIMIT_MAX) || 300,
});
app.use("/api", apiLimiter);

// Mount routes
app.use("/api", gameRoutes);
app.use("/api/escrow", escrowRoutes);
app.use("/api", authRoutes);
app.use("/api", botRoutes);
app.use("/api", healthRoutes);
app.use("/health", healthRoutes);
app.use("/api/referrals", referralRoutes);
app.use("/api/puzzles", puzzleRoutes);
app.use("/api", tournamentRoutes);
app.use("/api/endgame", endgameRoutes);
app.use("/api/studies", studyRoutes);
app.use("/api", achievementRoutes);
app.use(metricsRoutes);
app.use("/api", metricsRoutes);

// Root endpoint
app.get("/", (req, res) => {
  res.json({ status: "ok", name: "Chesster API", message: "Chesster backend running" });
});

// Legacy health endpoint
app.get("/health", (req, res) => {
  logger.info("Legacy health endpoint called");
  res.json({ status: "ok", message: "Chesster backend running" });
});

// API 404 handler: return JSON instead of default Express HTML for unmatched /api routes
app.use((req, res, next) => {
  if (req.path.startsWith("/api")) {
    return res.status(404).json({
      success: false,
      error: `API route not found: ${req.method} ${req.originalUrl}`,
    });
  }
  next();
});

// Global error handler (must be registered after all routes)
app.use(errorHandler);

// Install global process handlers for unhandled rejections / uncaught exceptions
installGlobalHandlers();

// Tracks which color (if any) each connected socket represents, so we know
// what to do on disconnect: gameCode -> { white: { socketId, status }, black: { socketId, status } }
const gamePresence = new Map();

function getPresenceEntry(gameCode) {
  if (!gamePresence.has(gameCode)) {
    gamePresence.set(gameCode, {
      white: { socketId: null, status: "offline" },
      black: { socketId: null, status: "offline" },
    });
  }
  return gamePresence.get(gameCode);
}

function broadcastPresence(gameCode, color, status) {
  const presence = getPresenceEntry(gameCode);
  presence[color].status = status;
  io.to(gameCode)
    .to(`spectator_chat:${gameCode}`)
    .emit("presence-update", { gameCode, color, status });
}

function maskGameForViewer(game, playerColor) {
  if (!game || !["blindfold", "fog_of_war"].includes(game.variant || game.game_type)) return game;
  const board = Array.isArray(game.board_state) ? game.board_state : null;
  if (!board) return game;
  return {
    ...game,
    board_state: undefined,
    fen: chessEngine.generateFogOfWarFen(board, playerColor, game.current_turn),
  };
}

function broadcastGameUpdate(gameCode, game) {
  const room = io.sockets.adapter.rooms.get(gameCode);
  if (room) {
    for (const socketId of room) {
      const target = io.sockets.sockets.get(socketId);
      const color = target?.data?.playerColor;
      target?.emit("game-update", maskGameForViewer(game, color || "white"));
    }
  }
  const spectatorRoomName = `spectator_chat:${gameCode}`;
  const spectatorRoom = io.sockets.adapter.rooms.get(spectatorRoomName);
  if (spectatorRoom && spectatorRoom.size > 0) {
    // Compute spectator view once and use Socket.IO's single-encode room broadcast
    // instead of serializing per-client in an unbounded O(N) loop (Issue #716).
    const spectatorPayload = maskGameForViewer(game, "white");
    io.to(spectatorRoomName).emit("game-update", spectatorPayload);
  }
}

function broadcastSpectatorCount(gameCode) {
  const spectatorRoom = io.sockets.adapter.rooms.get(`spectator_chat:${gameCode}`);
  const count = spectatorRoom ? spectatorRoom.size : 0;
  
  // Build spectator list with truncated addresses and usernames (if available)
  const spectatorList = [];
  if (spectatorRoom) {
    for (const socketId of spectatorRoom) {
      const socket = io.sockets.sockets.get(socketId);
      if (socket?.data?.address) {
        spectatorList.push({
          address: socket.data.address,
          username: socket.data.username || null,
        });
      }
    }
  }

  // Broadcast to both player room and spectator room so all viewers see the count
  io.to(gameCode).emit("spectator_count_update", { count, list: spectatorList });
  io.to(`spectator_chat:${gameCode}`).emit("spectator_count_update", { count, list: spectatorList });
}

const premoveDeps = { gameModel, chessEngine };
// Bound the premove chain: each side holds at most one premove, so two
// consecutive executions is the most that can legitimately happen.
const MAX_PREMOVE_CHAIN = 2;

/**
 * Finalize a committed move (snapshot cache, timing, clocks, broadcast), then
 * play the next player's queued premove in the same server tick if it is
 * still legal on the new board, or discard it and emit `premove_cancelled`
 * (Issue #890). Illegal premoves never touch game state.
 */
async function commitMoveAndRunPremoves(gameCode, moverColor, updated, depth = 0) {
  // Invalidate the reconcile/reconnect snapshot cache so a client that
  // reconciles immediately after this move sees it (Issue #434).
  gameController.invalidateGameStateSnapshot(gameCode);
  recordMoveCompleted(gameCode, moverColor);

  let clock = null;
  if (updated.status === "active") {
    clock = timerService.applyMove(gameCode, moverColor);
  } else {
    clearMoveTimingState(gameCode);
    await clearPremoves(premoveDeps, gameCode);
    timerService.clearTimer(gameCode);
    timerService.clearClock(gameCode);
  }

  broadcastGameUpdate(gameCode, { ...updated, clock });

  if (updated.status !== "active" || depth >= MAX_PREMOVE_CHAIN) return;

  const nextTurnColor = updated.current_turn || (moverColor === "white" ? "black" : "white");
  const queued = await getQueuedPremove(premoveDeps, gameCode, nextTurnColor);
  if (!queued) return;

  const result = await tryExecutePremove(premoveDeps, gameCode, nextTurnColor, queued);
  if (!result.executed) {
    io.to(gameCode).emit(PREMOVE_CANCELLED, {
      gameCode,
      color: nextTurnColor,
      reason: result.reason || "illegal-premove",
    });
    return;
  }
  await commitMoveAndRunPremoves(gameCode, nextTurnColor, result.game, depth + 1);
}

io.on("connection", (socket) => {
  socket.use(socketEventGuard.forSocket(socket));
  metricsRoutes.setConnectedClients(io.engine.clientsCount);

  // Public open-challenges lobby feed. Clients receive challenge_created,
  // challenge_removed and challenge_matched events for this room and fall
  // back to polling GET /api/games/pending while disconnected.
  socket.on("join-lobby-feed", () => {
    socket.join("lobby:feed");
  });

  socket.on("leave-lobby-feed", () => {
    socket.leave("lobby:feed");
  });

  // Accepts either a bare gameCode string (spectator join) or
  // { gameCode, playerColor } so we can track presence / handle reconnects.
  socket.on(
    "join-game",
    validateSocketPayload(JoinRoomPayload, async (payload, ack) => {
      const gameCode = typeof payload === "string" ? payload : payload?.gameCode || payload?.gameId;
      const playerColor = typeof payload === "object" ? payload?.playerColor : null;
      const requestedColor = playerColor;
      const token = typeof payload === "object" ? payload?.token : null;
      if (!gameCode) {
        if (typeof ack === "function") ack({ error: "missing-game-code" });
        return;
      }

      metricsRoutes.markGameConnected(gameCode);

      if (requestedColor && ["white", "black"].includes(requestedColor)) {
        // Server authority: a socket may only be bound to a player color if a
        // valid JWT proves it owns the wallet registered for that color in this
        // game. Without proof the connection is treated as a spectator, so a
        // spectator or attacker cannot impersonate a player over the socket.
        let boundColor = null;
        const claims = verifySocketToken(token);
        if (claims) {
          try {
            const game = await gameModel.getGame(gameCode);
            if (game) {
              metricsRoutes.markGameConnected(
                gameCode,
                game.variant || game.game_type || "standard"
              );
            }
            boundColor = resolvePlayerColor(game, claims.address);
          } catch (err) {
            boundColor = null;
          }
        }

        if (boundColor === requestedColor) {
          socket.join(gameCode);
          socket.data.gameCode = gameCode;
          socket.data.playerColor = boundColor;
          socket.data.address = claims.address;

          const presence = getPresenceEntry(gameCode);
          const wasReconnecting =
            timerService.isPendingForfeit(gameCode, boundColor) ||
            sessionService.getDisconnectionGraceStatus(gameCode, claims.address).active;

          // A same-color reconnect within the grace period cancels the pending
          // auto-forfeit and resumes the game/session normally.
          timerService.cancelReconnectGrace(gameCode, boundColor);
          sessionService.cancelDisconnectionGrace(gameCode, claims.address);

          presence[boundColor].socketId = socket.id;
          broadcastPresence(gameCode, boundColor, "online");

          // Start application-level heartbeat monitoring to detect dead mobile connections
          // (Issue #490: heartbeat ping-pong validation)
          timerService.startHeartbeat(socket, gameCode, boundColor);

          if (wasReconnecting) {
            socket.to(gameCode).emit("player-reconnected", { gameCode, color: boundColor });
          }
        } else {
          // Requested a color the caller cannot prove ownership of: stay a
          // spectator and let the client know the color binding was refused.
          socket.join(`spectator_chat:${gameCode}`);
          if (!socket.data?.isSpectator) {
            metricsRoutes.markSpectatorConnected?.();
          }
          socket.data.isSpectator = true;
          socket.data.gameCode = gameCode;
          socket.emit("auth-error", { gameCode, reason: "color-authentication-failed" });
        }
      } else {
        // Spectator: join the spectator_chat room, never the player game room
        socket.join(`spectator_chat:${gameCode}`);
        socket.data.isSpectator = true;
        socket.data.gameCode = gameCode;
      }

      // Let everyone in the room (including the joiner) know the current
      // presence snapshot so newly-joining spectators see accurate badges.
      const presence = getPresenceEntry(gameCode);
      socket.emit("presence-snapshot", {
        gameCode,
        white: presence.white.status,
        black: presence.black.status,
      });

      // Broadcast updated spectator count to all viewers
      broadcastSpectatorCount(gameCode);

      if (typeof ack === "function") ack({ success: true });
    })
  );

  // Server-authoritative move channel. The move is applied only when the socket
  // was bound to a player color via an authenticated join and it is that
  // player's turn in an active game; otherwise it is rejected without touching
  // game state. This blocks socket injection and client-side move spoofing.
  // A player registers a premove while the opponent is still to move (#583).
  // The server stamps the registration time so it cannot be backdated.
  socket.on("register-premove", ({ gameCode } = {}) => {
    const boundColor = socket.data.playerColor;
    if (!gameCode || !boundColor || socket.data.gameCode !== gameCode) return;
    registerPremove(gameCode, boundColor);
  });

  // Server-authoritative premove queue (Issue #890): the move itself is stored
  // server-side and played the instant the opponent's move commits, so bullet
  // and blitz players do not lose clock time to a network round-trip.
  socket.on(
    "register_premove",
    validateSocketPayload(RegisterPremoveSchema, async ({ gameCode, from, to, promotion }, ack) => {
      const boundColor = socket.data.playerColor;
      if (!boundColor || socket.data.gameCode !== gameCode) {
        if (typeof ack === "function") ack({ ok: false, code: "not-a-player" });
        return;
      }
      try {
        const game = await gameModel.getGame(gameCode);
        const result = await queuePremove(premoveDeps, gameCode, game, boundColor, { from, to, promotion });
        if (typeof ack === "function") ack(result.ok ? { ok: true } : { ok: false, code: result.code });
        if (result.ok) socket.emit("premove_registered", { gameCode, color: boundColor, from, to });
      } catch (err) {
        if (typeof ack === "function") ack({ ok: false, code: "premove-failed" });
      }
    })
  );

  socket.on(
    "cancel_premove",
    validateSocketPayload(CancelPremoveSchema, async ({ gameCode }, ack) => {
      const boundColor = socket.data.playerColor;
      if (!boundColor || socket.data.gameCode !== gameCode) {
        if (typeof ack === "function") ack({ ok: false, code: "not-a-player" });
        return;
      }
      const existed = await cancelPremove(premoveDeps, gameCode, boundColor);
      socket.emit(PREMOVE_CANCELLED, { gameCode, color: boundColor, reason: "cancelled" });
      if (typeof ack === "function") ack({ ok: true, cancelled: existed });
    })
  );

  socket.on("make-move", async ({ gameCode, from, to, promotion, premove } = {}) => {
    const moveStartedAt = Date.now();
    if (!gameCode) return;

    const boundColor = socket.data.playerColor;
    if (!boundColor || socket.data.gameCode !== gameCode) {
      socket.emit("move-rejected", { gameCode, reason: "not-a-player" });
      return;
    }

    // One move per game at a time, so a duplicate sees the turn already taken.
    await runSerializedMove(gameCode, async () => {
      try {
        const game = await gameModel.getGame(gameCode);
        const gate = authorizeMove(game, boundColor);
        if (!gate.ok) {
          socket.emit("move-rejected", { gameCode, reason: gate.code, message: gate.message });
          return;
        }

        // Burst / forged-premove gate (#583), after auth so spectators and
        // out-of-turn senders never reach (or pollute) the timing telemetry.
        const timing = checkMoveTiming(gameCode, boundColor, { isPremove: premove === true });
        if (!timing.ok) {
          antiCheatService.logMoveBurst({
            gameCode,
            walletAddress: socket.data.address,
            ip: socket.handshake?.address,
            deltaMs: timing.deltaMs,
            reason: timing.code,
          });
          socket.emit("move-rejected", {
            gameCode,
            reason: timing.code,
            message: "Move submitted too quickly",
          });
          return;
        }

      const moverColor = game.current_turn;
      const pendingDrawOffer = game.draw_offer || null;
      // A manual move supersedes any premove this player still had queued.
      await cancelPremove(premoveDeps, gameCode, moverColor);
      const updated = await gameModel.makeMove(gameCode, from, to, promotion);
      if (pendingDrawOffer && pendingDrawOffer !== moverColor) {
        gameController.clearDrawOfferTimer?.(gameCode);
        await gameModel.clearActiveDrawOffer?.(gameCode);
        io.to(gameCode).emit("game:draw_declined", {
          gameCode,
          offeredBy: pendingDrawOffer,
          declinedBy: moverColor,
          reason: "implicit_move",
          ply: Number(updated?.move_count ?? (Number(game.move_count ?? 0) + 1)),
        });
      }
      if (updated.status !== "active") {
        gameController.clearDrawOfferTimer?.(gameCode);
        await gameModel.clearDrawOfferState?.(gameCode);
      }
      metricsRoutes.observeMoveLatency(moveStartedAt);
      await commitMoveAndRunPremoves(gameCode, moverColor, updated);
    } catch (err) {
      socket.emit("move-rejected", { gameCode, reason: "invalid-move", message: err.message });
    }
  });

  socket.on("leave-game", (gameCode) => {
    socket.leave(gameCode);
  });
  socket.on(
    "leave-game",
    validateSocketPayload(LeaveGameSchema, (gameCode) => {
      const code = typeof gameCode === "string" ? gameCode : gameCode?.gameCode || gameCode?.gameId;
      if (code) {
        timerService.stopHeartbeat(socket, code);
        socket.leave(code);
        // Broadcast updated spectator count after leave
        broadcastSpectatorCount(code);
      }
    })
  );

  socket.on(
    "spectator:reaction",
    validateSocketPayload(SpectatorReactionSchema, ({ gameCode, emoji } = {}) => {
      const allowedEmojis = new Set(["🔥", "👏", "♟️", "🤯", "💀"]);
      if (!gameCode || !allowedEmojis.has(emoji)) return;

      const now = Date.now();
      const recentReactions = (socket.data.reactionTimestamps || []).filter(
        (timestamp) => now - timestamp < 1000
      );
      if (recentReactions.length >= 2) return;
      socket.data.reactionTimestamps = [...recentReactions, now];

      io.to(gameCode).emit("spectator:reaction", {
        id: `${socket.id}-${now}`,
        emoji,
        xOffset: 10 + Math.floor(Math.random() * 80),
      });
    })
  );

  /**
   * Heartbeat pong handler (Issue #490).
   * Client responds to ping_heartbeat with pong_heartbeat, including the
   * timestamp echoed back. This resets the missed heartbeat counter and
   * confirms the connection is alive (not suspended by mobile OS).
   */
  socket.on("pong_heartbeat", ({ timestamp } = {}) => {
    const { gameCode, playerColor } = socket.data || {};
    if (!gameCode || !playerColor) return;

    // Record successful pong response; resets miss counter
    timerService.recordHeartbeatAck(socket, gameCode, { timestamp });
  });

  socket.on("disconnect", async () => {
    // Release this socket's chat rate limiter buckets (Issue #464).
    clearChatRateLimit(socket.id);
    metricsRoutes.setConnectedClients(io.engine.clientsCount);
    metricsRoutes.markGameDisconnected(socket.data?.gameCode);
    if (socket.data?.isSpectator) {
      metricsRoutes.markSpectatorDisconnected?.();
    }
    const { gameCode, playerColor } = socket.data || {};
    if (!gameCode || !playerColor) {
      // Spectator disconnect: just broadcast updated count
      if (gameCode) {
        broadcastSpectatorCount(gameCode);
      }
      return;
    }

    // Stop heartbeat monitoring when socket disconnects
    timerService.stopHeartbeat(socket, gameCode);

    const presence = getPresenceEntry(gameCode);
    // Ignore stale disconnects from a socket that already got replaced by a
    // fresher reconnect (e.g. rapid refresh / duplicate tabs).
    if (presence[playerColor].socketId !== socket.id) return;

    const { shouldStartGrace, game } = await handleDisconnect({ gameModel }, gameCode, playerColor);
    if (!shouldStartGrace) return;

    presence[playerColor].socketId = null;
    broadcastPresence(gameCode, playerColor, "reconnecting");
    io.to(gameCode).emit("player_status", {
      color: playerColor,
      status: "disconnected",
      graceMs: 60 * 1000,
    });
    io.to(gameCode).emit("opponent_disconnected", {
      gameCode,
      color: playerColor,
      graceTimeSeconds: 60,
    });

    // Give the player a 60-second grace period to reconnect before the
    // match is auto-forfeited on their behalf (Issue #580). On expiry the
    // abandonment forfeit also settles escrow with the coordinator.
    const playerAddress =
      playerColor === "white" ? game?.player_white_address : game?.player_black_address;
    const opponentAddress =
      playerColor === "white" ? game?.player_black_address : game?.player_white_address;
    if (playerAddress && opponentAddress) {
      sessionService.startDisconnectionGrace(gameCode, playerAddress, opponentAddress, {
        onTimeout: () => timerService.forfeitForAbandonment(gameCode, playerColor),
      });
    } else {
      // Seat addresses unavailable (e.g. open lobby): fall back to the color-keyed timer.
      timerService.startReconnectGrace(gameCode, playerColor);
    }
  });

  socket.on(
    "reconnect_game",
    validateSocketPayload(ReconnectGameSchema, async ({ gameId, walletAddress, token }, ack) => {
      // Provide a clear ack callback for error/success responses
      const sendAck = (error, data) => {
        if (typeof ack === "function") {
          ack({ error, data });
        }
      };

      try {
        // ── 1. Validate inputs ─────────────────────────────────────────
        if (!gameId || !walletAddress || !token) {
          return sendAck("Missing gameId, walletAddress, or token");
        }

        // ── 2. Verify JWT token ────────────────────────────────────────
        let decoded;
        try {
          decoded = jwt.verify(token, JWT_SECRET);
        } catch (err) {
          return sendAck("Invalid or expired token");
        }

        // Verify the token's address matches the provided walletAddress
        const tokenAddress = decoded.address || decoded.sub;
        if (tokenAddress !== walletAddress) {
          return sendAck("Token does not match wallet address");
        }

        // ── 3. Fetch game and verify player is part of it ──────────────
        const gameModel = require("./models/gameModel");
        let game;
        try {
          game = await gameModel.getGame(gameId);
        } catch (err) {
          return sendAck("Game not found");
        }

        if (!game) {
          return sendAck("Game not found");
        }

        // Verify the wallet is actually one of the two players
        const isWhitePlayer = game.player_white_address === walletAddress;
        const isBlackPlayer = game.player_black_address === walletAddress;

        if (!isWhitePlayer && !isBlackPlayer) {
          return sendAck("You are not part of this game");
        }

        const playerColor = isWhitePlayer ? "white" : "black";

        // Verify game is still active
        if (game.status !== "active") {
          return sendAck(`Cannot reconnect to ${game.status} game`);
        }

        // ── 4. Cancel the reconnect grace timer ────────────────────────
        timerService.cancelReconnectGrace(gameId, playerColor);
        sessionService.cancelDisconnectionGrace(gameId, walletAddress);

        // ── 5. Rejoin the socket to the game room ─────────────────────
        socket.join(gameId);
        socket.data.gameCode = gameId;
        socket.data.playerColor = playerColor;

        // Update presence
        const presence = getPresenceEntry(gameId);
        presence[playerColor].socketId = socket.id;
        broadcastPresence(gameId, playerColor, "online");

        // ── 6. Compute precise clocks ──────────────────────────────────
        const clocks = timerService.getPreciseClocks(gameId);
        if (!clocks) {
          return sendAck("Clock not initialized for this game");
        }

        // ── 7. Fetch recent chat messages (last 20) ────────────────────
        let chatMessages = [];
        try {
          const allMessages = await gameModel.getChatMessages(gameId);
          chatMessages = allMessages.slice(-20); // Last 20 messages
        } catch (err) {
          logger.warn("Failed to fetch chat messages on reconnect", { gameId, error: err.message });
          // Non-critical; proceed without chat history
        }

        // ── 8. Fetch full move history ─────────────────────────────────
        let moves = [];
        try {
          moves = await gameModel.getMoves(gameId);
        } catch (err) {
          logger.warn("Failed to fetch moves on reconnect", { gameId, error: err.message });
          // Non-critical; proceed without moves
        }

        // ── 9. Build atomic rehydration payload ────────────────────────
        const rehydratePayload = {
          gameId,
          fen: ["blindfold", "fog_of_war"].includes(game.variant || game.game_type)
            ? chessEngine.generateFogOfWarFen(game.board_state, playerColor, game.current_turn)
            : game.board_state, // FEN representation
          moveHistory: moves.map((m) => ({
            from: m.from_position,
            to: m.to_position,
            piece: m.piece,
            promotion: m.promotion || null,
            moveNumber: m.move_number,
          })),
          currentTurn: game.current_turn,
          whiteTimeMs: clocks.whiteMs,
          blackTimeMs: clocks.blackMs,
          incrementMs: clocks.incrementMs,
          preset: clocks.preset,
          drawOfferedBy: game.draw_offer || null,
          recentChat: chatMessages.map((m) => ({
            id: m.id,
            playerColor: m.player_color,
            message: m.message,
            createdAt: m.created_at,
          })),
          inCheck: game.in_check || false,
          lastMove: game.last_move || null,
        };

        // ── 10. Emit atomic game:rehydrated event ──────────────────────
        socket.emit("game:rehydrated", rehydratePayload);

        // ── 11. Notify opponent of reconnection ────────────────────────
        socket.to(gameId).emit("player_reconnected", {
          gameId,
          color: playerColor,
          timestamp: new Date().toISOString(),
        });
        socket.to(gameId).emit("player_status", { color: playerColor, status: "reconnected" });
        socket.to(gameId).emit("opponent_reconnected", { gameCode: gameId, color: playerColor });

        // Confirm success via ack
        sendAck(null, { success: true, gameId, playerColor });
      } catch (err) {
        logger.error("reconnect_game handler error", { error: err.message, stack: err.stack });
        sendAck(err.message || "Reconnection failed");
      }
    })
  );

  // Versioned state-reconciliation protocol (Issue #434): a reconnecting
  // client reports the highest move index it has already applied, and the
  // server returns only the moves it missed plus a freshly computed
  // authoritative clock, instead of re-sending the full game state on every
  // reconnect. Must be called on a socket already bound to a player color via
  // `join-game` (or `reconnect_game`), which performs the JWT-authenticated
  // color binding this handler relies on.
  socket.on(
    "reconcile_state",
    validateSocketPayload(ReconcileStateSchema, async (payload, ack) => {
      const sendAck = (error, data) => {
        if (typeof ack === "function") ack({ error, data });
      };
      const { gameId, lastKnownMoveIndex } = payload;

      const boundColor = socket.data.playerColor;
      if (!boundColor || socket.data.gameCode !== gameId || !socket.data.address) {
        return sendAck("not-a-player");
      }

      try {
        // Re-derive seat ownership and cancel any pending auto-forfeit grace
        // timer from live game state (not just the socket's cached binding),
        // before any further await lets the timer race against firing.
        const reconnect = await handleReconnect(
          { gameModel, timerService, sessionService },
          gameId,
          socket.data.address
        );
        if (!reconnect.ok) {
          return sendAck(reconnect.message || "not-a-player");
        }

        const reconciled = await reconcileGameState(
          { gameController, timerService, chessEngine },
          gameId,
          lastKnownMoveIndex,
          reconnect.playerColor
        );
        if (!reconciled) return sendAck("game-not-found");

        socket.emit("STATE_RECONCILED", reconciled);
        sendAck(null, { success: true });
      } catch (err) {
        logger.error("reconcile_state handler error", { error: err.message, stack: err.stack });
        sendAck(err.message || "Reconciliation failed");
      }
    })
  );

  // Relay a rematch challenge to the opponent (Issue #254). No persisted
  // state — purely a transient notification between the two live sockets.
  socket.on(
    "request-rematch",
    validateSocketPayload(RequestRematchSchema, ({ gameCode, playerColor }) => {
      if (!gameCode || !["white", "black"].includes(playerColor)) return;
      socket.to(gameCode).emit("rematch-requested", { gameCode, playerColor });
    })
  );

  socket.on(
    "send-chat",
    validateSocketPayload(SendChatSchema, async ({ gameCode, gameId, playerColor, message }) => {
      const code = gameCode || gameId;
      if (!code || !playerColor || !message) return;
      if (!["white", "black"].includes(playerColor)) return;

      // At most 5 messages per rolling 10s window per socket and room (Issue #464).
      if (!enforceChatRateLimit(socket, code)) return;

      const moderation = moderateMessage(message);
      if (!moderation.accepted) return;

      const { data, error } = await supabase
        .from("chat_messages")
        .insert({
          game_code: code,
          player_color: playerColor,
          message: moderation.message,
        })
        .select()
        .single();

      if (!error && data) {
        io.to(code).emit("chat-message", {
          id: data.id,
          playerColor: data.player_color,
          message: data.message,
          createdAt: data.created_at,
        });
      }
    })
  );

  /**
   * Spectator chat message handler (Issue #678).
   *
   * Enforces 3-second per-spectator throttling to prevent spectator chat floods
   * that could distract players or leak move suggestions. Uses Redis for persistent
   * throttling across multiple server instances. Messages are sanitized using the
   * same moderation filter as player chat for consistency.
   *
   * Critical isolation: spectator messages are broadcast ONLY to the spectator_chat room,
   * never to the player game room. This ensures active players are shielded from
   * spectator chatter.
   */
  socket.on(
    "spectator_message",
    validateSocketPayload(SpectatorMessageSchema, async ({ gameCode, message }) => {
      if (!gameCode || !message) return;

      // Extract IP from socket.io handshake (matches HTTP rate-limiter convention)
      const clientIp = socket.handshake.address || socket.ip || "unknown";

      // Check Redis-backed throttle (3 seconds per spectator per game, Issue #678)
      const throttleCheck = await canSpectatorSendMessage(gameCode, clientIp);
      if (!throttleCheck.allowed) {
        return socket.emit("chat_error", {
          gameCode,
          message: `Please wait ${throttleCheck.nextAvailableIn}s before sending another message.`,
          error: "spectator_throttle_active",
          nextAvailableInSeconds: throttleCheck.nextAvailableIn,
        });
      }

      // Sanitize message using the existing moderation filter
      const moderation = moderateMessage(message);
      if (!moderation.accepted) {
        return socket.emit("chat_error", {
          gameCode,
          message: "Message rejected by content filter",
          error: "content_filter_rejected",
        });
      }

      // Broadcast ONLY to spectator_chat room, never to player game room
      // This is the core isolation guarantee (Issue #678 acceptance criteria)
      io.to(`spectator_chat:${gameCode}`).emit("new_spectator_message", {
        gameCode,
        message: moderation.message,
        createdAt: new Date().toISOString(),
      });
    })
  );
});

app.set("io", io);
timerService.init(io);
sessionService.setIo(io);
const botService = require("./services/botService");
const { createSorobanEventIndexerFromEnv } = require("./workers/sorobanEventIndexer");
let sorobanEventIndexer = null;
if (require.main === module) {
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.on(signal, async () => {
      try {
        // Stop polling Soroban RPC and let an in-flight page finish (Issue #889).
        if (sorobanEventIndexer) await sorobanEventIndexer.stop();
        // Terminate bot workers and kill their Stockfish processes so none are orphaned.
        await botService.shutdown();
      } finally {
        process.exit(0);
      }
    });
  }
  // Reconcile escrow state changed directly on-chain (disputes, timeout
  // claims, emergency refunds) back into PostgreSQL (Issue #889).
  try {
    sorobanEventIndexer = createSorobanEventIndexerFromEnv();
    if (sorobanEventIndexer) sorobanEventIndexer.start();
  } catch (error) {
    logger.error("Soroban event indexer failed to start", { error: error.message });
  }
  eventConsumer
    .start()
    .catch((error) => logger.error("Event consumer failed to start", { error: error.message }));
  cronService.start();
  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Chesster backend running on port ${PORT}`);
  });
}

module.exports = { app, server };
