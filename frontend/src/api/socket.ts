import { io, Socket } from "socket.io-client";
import type { GameState } from "../types/game";

export interface ChatMessage {
  id: string;
  playerColor: "white" | "black";
  message: string;
  createdAt: string;
}

export interface SpectatorCountEvent {
	count: number;
	list?: Array<{ address: string; username?: string | null }>;
}

export interface SpectatorReaction {
  id: string;
  emoji: string;
  xOffset: number;
}

/** A spectator currently watching a game, as reported by spectator presence events (#705). */
export interface SpectatorPresence {
  address: string;
  name?: string;
  rating?: number;
  /** Unix epoch milliseconds when the spectator joined. */
  joinedAt?: number;
  badge?: "master" | "verified" | "organizer";
}

/** Payload of the server's presence/reconnection events (#317). */
export interface OpponentStatusEvent {
  gameCode?: string;
  gameId?: string;
  color: "white" | "black";
  status?: string;
  forfeited?: boolean;
}

export interface MatchReadyEvent {
  gameCode: string;
  round: number | string;
  opponentName: string;
  opponentRating?: number | string;
  color: "white" | "black";
}

/** A waiting public game shown in the open-challenges lobby feed. */
export interface OpenChallenge {
  gameCode: string;
  creatorAddress: string;
  creatorUsername?: string | null;
  creatorElo: number;
  timeControlSeconds: number;
  timeIncrementSeconds: number;
  variant: string;
  wagerAmount: number;
  tokenSymbol?: string;
  tokenAddress?: string | null;
  createdAt: string;
}

export interface LobbyChallengeRemoved {
  gameCode: string;
  reason?: "matched" | "cancelled" | string;
}

export interface LobbyChallengeMatched extends LobbyChallengeRemoved {
  matchedBy?: string | null;
}

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || "http://localhost:3000/";

// Latency measurement interval (Issue #401)
const LATENCY_CHECK_INTERVAL = 10000; // 10 seconds

/** Full tournament refresh pushed to a tournament room (Issue #895). */
export interface TournamentUpdatedEvent {
  tournamentId: string;
  tournament?: Record<string, unknown> & { bracket_matches?: unknown[] };
  bracket_matches?: unknown[];
}

/** Single bracket match change pushed to a tournament room (Issue #895). */
export interface BracketMatchUpdatedEvent {
  tournamentId: string;
  match: Record<string, unknown>;
}

class SocketService {
  private socket: Socket | null = null;
  private latencyInterval: ReturnType<typeof setInterval> | null = null;

  connect() {
    if (!this.socket) {
      this.socket = io(BACKEND_URL);
      this.setupConnectionListeners();
      this.startLatencyMonitoring();
    }
    return this.socket;
  }

  disconnect() {
    this.stopLatencyMonitoring();
    if (this.socket) {
      this.socket.disconnect();
      this.socket = null;
    }
  }

  /**
   * Setup connection status listeners (Issue #401)
   */
  private setupConnectionListeners() {
    if (!this.socket) return;

    this.socket.on("connect", () => {
      // Update store when connected
      import("../store/gameStore").then(({ useGameStore }) => {
        useGameStore.getState().setSocketStatus("connected");
        useGameStore.getState().setReconnectAttempts(0);
      });
    });

    this.socket.on("disconnect", () => {
      // Update store when disconnected
      import("../store/gameStore").then(({ useGameStore }) => {
        useGameStore.getState().setSocketStatus("disconnected");
      });
    });

    this.socket.io.on("reconnect_attempt", (attemptNumber) => {
      // Update store with reconnection attempt count
      import("../store/gameStore").then(({ useGameStore }) => {
        useGameStore.getState().setSocketStatus("reconnecting");
        useGameStore.getState().setReconnectAttempts(attemptNumber);
      });
    });

    this.socket.io.on("reconnect", () => {
      // Successfully reconnected
      import("../store/gameStore").then(({ useGameStore }) => {
        useGameStore.getState().setSocketStatus("connected");
        useGameStore.getState().setReconnectAttempts(0);
      });
    });
  }

  /**
   * Measure round-trip latency (Issue #401)
   */
  measureLatency(onLatency: (ms: number) => void) {
    if (!this.socket) return;

    const start = Date.now();
    this.socket.emit("ping:check", () => {
      const latency = Date.now() - start;
      onLatency(latency);
    });
  }

  /**
   * Start periodic latency monitoring (Issue #401)
   */
  private startLatencyMonitoring() {
    if (this.latencyInterval) return;

    this.latencyInterval = setInterval(() => {
      if (this.socket?.connected) {
        this.measureLatency((ms) => {
          import("../store/gameStore").then(({ useGameStore }) => {
            useGameStore.getState().setPingMs(ms);
          });
        });
      }
    }, LATENCY_CHECK_INTERVAL);
  }

  /**
   * Stop latency monitoring
   */
  private stopLatencyMonitoring() {
    if (this.latencyInterval) {
      clearInterval(this.latencyInterval);
      this.latencyInterval = null;
    }
  }

  /**
   * Get raw socket instance
   */
  getSocket(): Socket | null {
    return this.socket;
  }

  joinGame(gameCode: string) {
    this.socket?.emit("join-game", gameCode);
  }

  leaveGame(gameCode: string) {
    this.socket?.emit("leave-game", gameCode);
  }

  onGameUpdate(callback: (data: GameState) => void) {
    this.socket?.off("game-update");
    this.socket?.on("game-update", callback);
  }

  offGameUpdate() {
    this.socket?.off("game-update");
  }

  onTimerTick(callback: (data: { secondsLeft: number }) => void) {
    this.socket?.on("timer-tick", callback);
  }

  offTimerTick() {
    this.socket?.off("timer-tick");
  }

  sendChatMessage(gameCode: string, playerColor: string, message: string) {
    this.socket?.emit("send-chat", { gameCode, playerColor, message });
  }

  onChatMessage(callback: (data: ChatMessage) => void) {
    this.socket?.off("chat-message");
    this.socket?.on("chat-message", callback);
  }

  sendReaction(gameCode: string, emoji: string) {
    this.socket?.emit("spectator:reaction", { gameCode, emoji });
  }

  onReaction(callback: (data: SpectatorReaction) => void) {
    this.socket?.off("spectator:reaction");
    this.socket?.on("spectator:reaction", callback);
  }

  offReaction() {
    this.socket?.off("spectator:reaction");
  }

  onSpectatorJoined(callback: (data: SpectatorPresence) => void) {
    this.socket?.off("spectator_joined");
    this.socket?.on("spectator_joined", callback);
  }

  onSpectatorLeft(callback: (data: { address: string }) => void) {
    this.socket?.off("spectator_left");
    this.socket?.on("spectator_left", callback);
  }

  offSpectatorPresence() {
    this.socket?.off("spectator_joined");
    this.socket?.off("spectator_left");
  }

  offChatMessage() {
    this.socket?.off("chat-message");
  }

  /** Join the live room for a tournament bracket (Issue #895). */
  joinTournament(tournamentId: string) {
    this.socket?.emit("join-tournament", { tournamentId });
  }

  /** Leave a tournament bracket room. */
  leaveTournament(tournamentId: string) {
    this.socket?.emit("leave-tournament", { tournamentId });
  }

  /**
   * Subscribe to live bracket updates for a tournament room. Returns an
   * unsubscribe function that removes exactly these listeners.
   */
  onTournamentBracketUpdates(handlers: {
    onTournamentUpdated?: (data: TournamentUpdatedEvent) => void;
    onBracketMatchUpdated?: (data: BracketMatchUpdatedEvent) => void;
    onConnectionChange?: (connected: boolean) => void;
  }): () => void {
    const socket = this.socket;
    if (!socket) return () => {};
    const handleConnect = () => handlers.onConnectionChange?.(true);
    const handleDisconnect = () => handlers.onConnectionChange?.(false);
    const tournamentUpdated = handlers.onTournamentUpdated;
    const matchUpdated = handlers.onBracketMatchUpdated;

    if (tournamentUpdated) socket.on("tournament_updated", tournamentUpdated);
    if (matchUpdated) socket.on("bracket_match_updated", matchUpdated);
    socket.on("connect", handleConnect);
    socket.on("disconnect", handleDisconnect);
    handlers.onConnectionChange?.(socket.connected);

    return () => {
      if (tournamentUpdated) socket.off("tournament_updated", tournamentUpdated);
      if (matchUpdated) socket.off("bracket_match_updated", matchUpdated);
      socket.off("connect", handleConnect);
      socket.off("disconnect", handleDisconnect);
    };
  }

  onTournamentMatchCompleted(callback: (data: unknown) => void) {
    this.socket?.on("tournament:match_completed", callback);
  }

  offTournamentMatchCompleted() {
    this.socket?.off("tournament:match_completed");
  }

  onTournamentMatchReady(callback: (data: MatchReadyEvent) => void) {
    this.socket?.on("tournament:match_ready", callback);
  }

  offTournamentMatchReady() {
    this.socket?.off("tournament:match_ready");
  }

  requestRematch(gameCode: string, playerColor: string) {
    this.socket?.emit("request-rematch", { gameCode, playerColor });
  }

  onRematchRequested(callback: (data: { gameCode: string; playerColor: string }) => void) {
    this.socket?.off("rematch-requested");
    this.socket?.on("rematch-requested", callback);
  }

  offRematchRequested() {
    this.socket?.off("rematch-requested");
  }

  // ── Opponent presence (#317) ───────────────────────────────────────────
  // The server broadcasts "presence-update" when a player's socket drops
  // (status "reconnecting") and again after the 60 s grace period expires
  // with the match auto-forfeited (status "offline", forfeited true).
  onOpponentReconnecting(callback: (data: OpponentStatusEvent) => void) {
    this.socket?.off("presence-update");
    this.socket?.on("presence-update", callback);
  }

  offOpponentReconnecting() {
    this.socket?.off("presence-update");
  }

  // The reconnecting player's client cancels the grace timer through the
  // join-game or reconnect_game handlers, which emit the same event under
  // two spellings; both are wired so the banner dismisses either way.
  onOpponentReconnected(callback: (data: OpponentStatusEvent) => void) {
    this.socket?.off("player_reconnected");
    this.socket?.off("player-reconnected");
    this.socket?.on("player_reconnected", callback);
    this.socket?.on("player-reconnected", callback);
  }

  offOpponentReconnected() {
    this.socket?.off("player_reconnected");
    this.socket?.off("player-reconnected");
  }

  onSpectatorCountUpdate(callback: (data: SpectatorCountEvent) => void) {
    this.socket?.off("spectator_count_update");
    this.socket?.on("spectator_count_update", callback);
  }

  offSpectatorCountUpdate() {
    this.socket?.off("spectator_count_update");
  }

  // ── Open challenges lobby feed ─────────────────────────────────────────
  joinLobbyFeed() {
    this.socket?.emit("join-lobby-feed");
  }

  leaveLobbyFeed() {
    this.socket?.emit("leave-lobby-feed");
  }

  onLobbyConnect(callback: () => void) {
    this.socket?.on("connect", callback);
  }

  offLobbyConnect(callback?: () => void) {
    if (callback) this.socket?.off("connect", callback);
    else this.socket?.off("connect");
  }

  onChallengeCreated(callback: (challenge: OpenChallenge) => void) {
    this.socket?.on("lobby:challenge_created", callback);
  }

  offChallengeCreated(callback?: (challenge: OpenChallenge) => void) {
    if (callback) this.socket?.off("lobby:challenge_created", callback);
    else this.socket?.off("lobby:challenge_created");
  }

  onChallengeRemoved(callback: (event: LobbyChallengeRemoved) => void) {
    this.socket?.on("lobby:challenge_removed", callback);
  }

  offChallengeRemoved(callback?: (event: LobbyChallengeRemoved) => void) {
    if (callback) this.socket?.off("lobby:challenge_removed", callback);
    else this.socket?.off("lobby:challenge_removed");
  }

  onChallengeMatched(callback: (event: LobbyChallengeMatched) => void) {
    this.socket?.on("lobby:challenge_matched", callback);
  }

  offChallengeMatched(callback?: (event: LobbyChallengeMatched) => void) {
    if (callback) this.socket?.off("lobby:challenge_matched", callback);
    else this.socket?.off("lobby:challenge_matched");
  }
}

export const socketService = new SocketService();

export function getSocket(): Socket {
  return socketService.connect();
}
