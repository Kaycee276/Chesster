import { calculateNewRating, DEFAULT_PUZZLE_RATING } from "../utils/glickoCalculator";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { useEffect, useRef } from "react";
import { api } from "../api/gameApi";
import { socketService } from "../api/socket";
import type { ChatMessage } from "../api/socket";
import { useToastStore } from "./toastStore";
import { soundService } from "../services/soundService";
import type { GameState, MoveRecord } from "../types/game";
import type { PieceSetKey } from "./themeStore";
import { MAX_PREMOVES, type QueuedPremove } from "../utils/premoveQueue";

// ── Module-level local countdown timer ────────────────────────────────────────
let _timerInterval: ReturnType<typeof setInterval> | null = null;

// Debounce guard so concurrent polls/socket updates don't spam /moves.
let _loadingMoves = false;

function startLocalTimer() {
  if (_timerInterval !== null) return; // already running
  _timerInterval = setInterval(() => {
    useGameStore.setState((s) => {
      if (s.status !== "active") return s;

      const newSecondsLeft = Math.max(0, s.secondsLeft - 1);

      // Play low-time tick sound: active player with < 10 seconds remaining
      // Threshold is < 10s (not <=) so tick starts exactly when 10s is reached on next interval
      const isActivePlayerLowTime =
        s.playerColor === s.currentTurn && newSecondsLeft > 0 && newSecondsLeft < 10;

      if (isActivePlayerLowTime && soundService.isEnabled()) {
        soundService.lowTimeTick();
      }

      return { secondsLeft: newSecondsLeft };
    });
  }, 1000);
}

function stopLocalTimer() {
  if (_timerInterval !== null) {
    clearInterval(_timerInterval);
    _timerInterval = null;
  }
}

interface GameStore {
  puzzleRating: number;
  puzzleRD: number;
  puzzleVolatility: number;
  ratedPuzzleIds: string[];
  updatePuzzleRating: (puzzleRating: number, isSolved: boolean, puzzleId: string) => number | null;
  gameCode: string | null;
  playerColor: "white" | "black" | null;
  // Network connection state (Issue #401)
  pingMs: number;
  socketStatus: "connected" | "reconnecting" | "disconnected";
  reconnectAttempts: number;
  setPingMs: (ms: number) => void;
  setSocketStatus: (status: "connected" | "reconnecting" | "disconnected") => void;
  setReconnectAttempts: (attempts: number) => void;
  playerAddress: string | null;
  board: string[][];
  currentTurn: "white" | "black";
  status: string;
  inCheck?: boolean;
  winner?: string | null;
  endReason?: string | null;
  drawOffer?: string | null;
  turnStartedAt?: string | null;
  secondsLeft: number;
  timeControlSeconds: number;
  capturedWhite?: string[];
  capturedBlack?: string[];
  lastMove?: {
    from: [number, number];
    to: [number, number];
    piece: string;
  } | null;
  selectedSquare: [number, number] | null;
  // Premove queue (#473, #898): FIFO of up to MAX_PREMOVES speculative moves
  // entered during the opponent's turn. Squares use board indices to match
  // ChessBoard; the head fires first when the turn arrives.
  premoveQueue: QueuedPremove[];
  /** Appends a premove; returns false (queue unchanged) when it is full. */
  enqueuePremove: (premove: QueuedPremove) => boolean;
  /** Removes and returns the head premove. */
  shiftPremove: () => QueuedPremove | undefined;
  /** Cancels every queued premove. */
  clearPremoves: () => void;
  // Move history + board playback rewind
  moveHistory: MoveRecord[];
  viewingIndex: number | null;
  // Escrow / wager info (populated from fetched game state)
  wagerAmount?: number | string | null;
  tokenAddress?: string | null;
  escrowStatus?: string | null;
  escrowCreateTx?: string | null;
  escrowJoinTx?: string | null;
  escrowResolveTx?: string | null;
  // Chat
  chatMessages: ChatMessage[];
  unreadCount: number;
  chatOpen: boolean;
  // Spectator count and list
  spectatorCount: number;
  spectatorList: Array<{ address: string; username?: string | null }>;
  setSpectatorData: (count: number, list?: Array<{ address: string; username?: string | null }>) => void;
  isOpponentMuted: boolean;
  toggleOpponentMute: () => void;
  // Blindfold mode for training calculation skills
  blindfoldMode: "none" | "white" | "black" | "all";
  setBlindfoldMode: (mode: "none" | "white" | "black" | "all") => void;
  isBlindfoldMode: boolean;
  toggleBlindfoldMode: () => void;
  // Streamer mode for broadcasting matches securely
  isStreamerMode: boolean;
  toggleStreamerMode: () => void;
  // Haptic feedback for touch and interactions (#439)
  isHapticsEnabled: boolean;
  toggleHaptics: () => void;
  // Move confirmation for high-stakes games (Issue #493)
  isMoveConfirmationEnabled: boolean;
  toggleMoveConfirmation: () => void;
  // Auto-queen promotion preference (Issue #671)
  autoQueen: boolean;
  toggleAutoQueen: () => void;
  // Piece set preference for rendering (Issue #495)
  pieceSet: PieceSetKey | "classic";
  setPieceSet: (set: PieceSetKey | "classic") => void;
  masterVolume: number;
  setMasterVolume: (volume: number) => void;
  moveSoundsEnabled: boolean;
  toggleMoveSounds: () => void;
  alertSoundsEnabled: boolean;
  toggleAlertSounds: () => void;
  // Settings modal visibility
  isSettingsOpen: boolean;
  setSettingsOpen: (open: boolean) => void;

  createGame: (
    walletAddress: string,
    wagerAmount?: string,
    timeControlSeconds?: number,
    timeIncrementSeconds?: number
  ) => Promise<void>;
  joinGame: (code: string, color: "white" | "black", walletAddress: string) => Promise<void>;
  rejoinGame: (code: string) => Promise<void>;
  fetchGameState: () => Promise<void>;
  makeMove: (from: [number, number], to: [number, number], promotion?: string) => Promise<void>;
  selectSquare: (pos: [number, number] | null) => void;
  loadMoveHistory: () => Promise<void>;
  setViewingIndex: (index: number | null) => void;
  updateGameState: (data: GameState) => void;
  tryExecutePremove: () => Promise<boolean>;
  resignGame: () => Promise<void>;
  offerDraw: () => Promise<void>;
  acceptDraw: () => Promise<void>;
  leaveGame: () => void;
  reset: () => void;
  loadChatHistory: () => Promise<void>;
  sendChatMessage: (message: string) => void;
  addChatMessage: (msg: ChatMessage) => void;
  setChatOpen: (open: boolean) => void;
}

export const useGameStore = create<GameStore>()(
  persist(
    (set, get) => ({
      puzzleRating: DEFAULT_PUZZLE_RATING.rating,
      puzzleRD: DEFAULT_PUZZLE_RATING.rd,
      puzzleVolatility: DEFAULT_PUZZLE_RATING.volatility,
      ratedPuzzleIds: [],
      updatePuzzleRating: (puzzleRating, isSolved, puzzleId) => {
        const state = get();
        if (state.ratedPuzzleIds.includes(puzzleId)) return null;
        const next = calculateNewRating({ rating: state.puzzleRating, rd: state.puzzleRD, volatility: state.puzzleVolatility }, puzzleRating, isSolved);
        set({ puzzleRating: next.rating, puzzleRD: next.rd, puzzleVolatility: next.volatility,
          ratedPuzzleIds: [...state.ratedPuzzleIds, puzzleId] });
        return Math.round(next.rating) - Math.round(state.puzzleRating);
      },
      gameCode: null,
      playerColor: null,
      playerAddress: null,
      board: [],
      currentTurn: "white",
      status: "",
      inCheck: false,
      winner: null,
      endReason: null,
      drawOffer: null,
      turnStartedAt: null,
      secondsLeft: 600,
      timeControlSeconds: 600,
      capturedWhite: [],
      capturedBlack: [],
      lastMove: null,
      selectedSquare: null,
      premoveQueue: [],
      enqueuePremove: (premove) => {
        if (get().premoveQueue.length >= MAX_PREMOVES) return false;
        set({ premoveQueue: [...get().premoveQueue, premove] });
        return true;
      },
      shiftPremove: () => {
        const [head, ...rest] = get().premoveQueue;
        if (head) set({ premoveQueue: rest });
        return head;
      },
      clearPremoves: () => set({ premoveQueue: [], selectedSquare: null }),
      moveHistory: [],
      viewingIndex: null,
      wagerAmount: null,
      tokenAddress: null,
      escrowStatus: null,
      escrowCreateTx: null,
      escrowJoinTx: null,
      escrowResolveTx: null,
      chatMessages: [],
      unreadCount: 0,
      chatOpen: false,
      spectatorCount: 0,
      spectatorList: [],
      isOpponentMuted: false,
      // Network state (Issue #401)
      pingMs: 0,
      socketStatus: "disconnected",
      reconnectAttempts: 0,
      blindfoldMode: "none" as "none" | "white" | "black" | "all",
      isBlindfoldMode: false,
      isStreamerMode: false,
      isHapticsEnabled: true,
      isMoveConfirmationEnabled: false,
      autoQueen: false,
      pieceSet: "classic" as "classic" | "neo" | "wood",
      masterVolume: soundService.getVolume(),
      moveSoundsEnabled: JSON.parse(localStorage.getItem("chesster:moveSoundsEnabled") ?? "true"),
      alertSoundsEnabled: JSON.parse(localStorage.getItem("chesster:alertSoundsEnabled") ?? "true"),
      isSettingsOpen: false,

      setBlindfoldMode: (mode: "none" | "white" | "black" | "all") =>
        set({ blindfoldMode: mode, isBlindfoldMode: mode !== "none" }),
      toggleBlindfoldMode: () =>
        set((s) => {
          const isActive = s.blindfoldMode !== "none" || s.isBlindfoldMode;
          const next = isActive ? "none" : "all";
          return { blindfoldMode: next, isBlindfoldMode: !isActive };
        }),
      toggleStreamerMode: () =>
        set((s) => ({ isStreamerMode: !s.isStreamerMode })),
      toggleOpponentMute: () =>
        set((s) => ({ isOpponentMuted: !s.isOpponentMuted })),
      setSpectatorData: (count, list) =>
        set({ spectatorCount: Math.max(0, count), spectatorList: Array.isArray(list) ? list : [] }),
      toggleHaptics: () =>
        set((s) => ({ isHapticsEnabled: !s.isHapticsEnabled })),
      toggleMoveConfirmation: () =>
        set((s) => ({ isMoveConfirmationEnabled: !s.isMoveConfirmationEnabled })),
      toggleAutoQueen: () =>
        set((s) => ({ autoQueen: !s.autoQueen })),
      setPieceSet: (set_value: PieceSetKey | "classic") =>
        set({ pieceSet: set_value }),
      setMasterVolume: (volume: number) => {
        const normalized = Math.min(1, Math.max(0, volume));
        soundService.setMasterVolume(normalized);
        set({ masterVolume: normalized });
      },
      toggleMoveSounds: () =>
        set((s) => {
          const newState = !s.moveSoundsEnabled;
          localStorage.setItem("chesster:moveSoundsEnabled", JSON.stringify(newState));
          return { moveSoundsEnabled: newState };
        }),
      toggleAlertSounds: () =>
        set((s) => {
          const newState = !s.alertSoundsEnabled;
          localStorage.setItem("chesster:alertSoundsEnabled", JSON.stringify(newState));
          return { alertSoundsEnabled: newState };
        }),
      setSettingsOpen: (open: boolean) =>
        set({ isSettingsOpen: open }),

      // Network state setters (Issue #401)
      setPingMs: (ms: number) => set({ pingMs: ms }),
      setSocketStatus: (status) => set({ socketStatus: status }),
      setReconnectAttempts: (attempts: number) => set({ reconnectAttempts: attempts }),

      createGame: async (
        walletAddress: string,
        wagerAmount?: string,
        timeControlSeconds?: number,
        timeIncrementSeconds?: number
      ) => {
        const data = await api.createGame(
          "chess",
          walletAddress,
          wagerAmount,
          timeControlSeconds,
          undefined,
          timeIncrementSeconds
        );
        if (data.success) {
          await get().joinGame(data.data.game_code, "white", walletAddress);
        } else {
          throw new Error(data.error || "Failed to create game");
        }
      },

      joinGame: async (code: string, color: "white" | "black", walletAddress: string) => {
        const data = await api.joinGame(code, color, walletAddress);
        if (data.success) {
          set({
            gameCode: code,
            playerColor: color,
            playerAddress: walletAddress,
          });
          await get().fetchGameState();
          await get().loadMoveHistory();

          socketService.connect();
          socketService.joinGame(code);
          socketService.onGameUpdate((gameData) => {
            get().updateGameState(gameData);
          });
          socketService.onChatMessage((msg) => {
            get().addChatMessage(msg);
          });
          socketService.onSpectatorCountUpdate?.((event) => {
            if (typeof event?.count === "number" && event.count >= 0) {
              const list = Array.isArray(event.list) ? event.list : [];
              get().setSpectatorData(event.count, list);
            }
          });

          await get().loadChatHistory();

          if (get().status === "active") {
            startLocalTimer();
          }
        } else {
          const error = new Error(data.error || "Failed to join game") as Error & { status?: number };
          error.status = data.httpStatus;
          throw error;
        }
      },

      rejoinGame: async (code: string) => {
        const { playerColor } = get();
        if (!playerColor) return;

        const data = await api.getGame(code);
        if (data.success) {
          const tcs = data.data.time_control_seconds ?? 600;
          let secondsLeft = tcs;
          // Use game_started_at (set once when both players join) to compute
          // elapsed time — gives an accurate timer even after page reload.
          if (data.data.status === "active" && data.data.game_started_at) {
            const elapsed = Math.floor(
              (Date.now() - new Date(data.data.game_started_at).getTime()) / 1000
            );
            secondsLeft = Math.max(0, tcs - elapsed);
          }
          set({
            gameCode: code,
            board: data.data.board_state,
            currentTurn: data.data.current_turn,
            status: data.data.status,
            inCheck: data.data.in_check ?? false,
            winner: data.data.winner ?? null,
            endReason: data.data.end_reason ?? null,
            drawOffer: data.data.draw_offer ?? null,
            turnStartedAt: data.data.turn_started_at ?? null,
            secondsLeft,
            timeControlSeconds: tcs,
            capturedWhite: data.data.captured_white ?? [],
            capturedBlack: data.data.captured_black ?? [],
            lastMove: data.data.last_move ?? null,
            wagerAmount: data.data.wager_amount ?? null,
            tokenAddress: data.data.token_address ?? null,
            escrowStatus: data.data.escrow_status ?? null,
            escrowCreateTx: data.data.escrow_create_tx ?? null,
            escrowJoinTx: data.data.escrow_join_tx ?? null,
            escrowResolveTx: data.data.escrow_resolve_tx ?? null,
          });

          socketService.connect();
          socketService.joinGame(code);
          socketService.onGameUpdate((gameData) => {
            get().updateGameState(gameData);
          });
          socketService.onChatMessage((msg) => {
            get().addChatMessage(msg);
          });
          socketService.onSpectatorCountUpdate?.((event) => {
            if (typeof event?.count === "number" && event.count >= 0) {
              const list = Array.isArray(event.list) ? event.list : [];
              get().setSpectatorData(event.count, list);
            }
          });

          await get().loadChatHistory();
          await get().loadMoveHistory();

          if (data.data.status === "active") {
            startLocalTimer();
          }
        } else {
          throw new Error(data.error);
        }
      },

      fetchGameState: async () => {
        const { gameCode, status: prevStatus } = get();
        if (!gameCode) return;

        const data = await api.getGame(gameCode);
        if (data.success) {
          const tcs = data.data.time_control_seconds ?? 600;
          const nextStatus = data.data.status;
          const isTransitionToActive = nextStatus === "active" && prevStatus === "waiting";

          // Single source of truth for the timer: game_started_at (set once
          // when both players join). Both clients compute the same secondsLeft
          // from the same origin timestamp.
          let secondsLeft = get().secondsLeft;
          if (nextStatus === "active" && data.data.game_started_at) {
            const elapsed = Math.floor(
              (Date.now() - new Date(data.data.game_started_at).getTime()) / 1000
            );
            secondsLeft = Math.max(0, tcs - elapsed);
          }

          set({
            board: data.data.board_state,
            currentTurn: data.data.current_turn,
            status: nextStatus,
            inCheck: data.data.in_check ?? false,
            winner: data.data.winner ?? null,
            endReason: data.data.end_reason ?? null,
            drawOffer: data.data.draw_offer ?? null,
            turnStartedAt: data.data.turn_started_at ?? null,
            secondsLeft,
            timeControlSeconds: tcs,
            capturedWhite: data.data.captured_white ?? [],
            capturedBlack: data.data.captured_black ?? [],
            lastMove: data.data.last_move ?? null,
            wagerAmount: data.data.wager_amount ?? null,
            tokenAddress: data.data.token_address ?? null,
            escrowStatus: data.data.escrow_status ?? null,
            escrowCreateTx: data.data.escrow_create_tx ?? null,
            escrowJoinTx: data.data.escrow_join_tx ?? null,
            escrowResolveTx: data.data.escrow_resolve_tx ?? null,
          });

          if (data.data.move_count != null && get().moveHistory.length < data.data.move_count) {
            get().loadMoveHistory();
          }

          if (isTransitionToActive) {
            startLocalTimer();
          }

          if (nextStatus === "finished") {
            stopLocalTimer();
          }
        }
      },

      makeMove: async (from: [number, number], to: [number, number], promotion?: string) => {
        const { gameCode } = get();
        if (!gameCode) return;

        const data = await api.makeMove(gameCode, from, to, promotion);
        if (data.success) {
          set({
            board: data.data.board_state,
            currentTurn: data.data.current_turn,
            status: data.data.status,
            inCheck: data.data.in_check ?? false,
            winner: data.data.winner ?? null,
            endReason: data.data.end_reason ?? null,
            drawOffer: data.data.draw_offer ?? null,
            turnStartedAt: data.data.turn_started_at ?? null,
            capturedWhite: data.data.captured_white ?? [],
            capturedBlack: data.data.captured_black ?? [],
            lastMove: data.data.last_move ?? null,
            selectedSquare: null,
            escrowStatus: data.data.escrow_status ?? null,
            escrowResolveTx: data.data.escrow_resolve_tx ?? null,
          });
          get().setViewingIndex(null);
          get().loadMoveHistory();
          if (data.data.status !== "active") {
            stopLocalTimer();
          }
        } else {
          throw new Error(data.error);
        }
      },

      updateGameState: (data: GameState) => {
        const tcs = data.time_control_seconds ?? get().timeControlSeconds;
        let secondsLeft = get().secondsLeft;
        if (data.status === "active" && data.game_started_at) {
          const elapsed = Math.floor(
            (Date.now() - new Date(data.game_started_at).getTime()) / 1000
          );
          secondsLeft = Math.max(0, tcs - elapsed);
        }
        set({
          board: data.board_state,
          currentTurn: data.current_turn,
          status: data.status,
          inCheck: data.in_check ?? false,
          winner: data.winner ?? null,
          endReason: data.end_reason ?? null,
          drawOffer: data.draw_offer ?? null,
          turnStartedAt: data.turn_started_at ?? null,
          secondsLeft,
          timeControlSeconds: tcs,
          capturedWhite: data.captured_white ?? [],
          capturedBlack: data.captured_black ?? [],
          lastMove: data.last_move ?? null,
          wagerAmount: data.wager_amount ?? null,
          tokenAddress: data.token_address ?? null,
          escrowStatus: data.escrow_status ?? null,
          escrowCreateTx: data.escrow_create_tx ?? null,
          escrowJoinTx: data.escrow_join_tx ?? null,
          escrowResolveTx: data.escrow_resolve_tx ?? null,
        });
        if (data.move_count != null && get().moveHistory.length < data.move_count) {
          get().loadMoveHistory();
        }
        if (data.status !== "active") {
          stopLocalTimer();
          // A finished game invalidates any queued premove.
          if (get().premoveQueue.length) set({ premoveQueue: [] });
          return;
        }
        // Opponent move arrived: auto-execute a legal queued premove (#473).
        const { premoveQueue, playerColor, currentTurn, status } = get();
        if (premoveQueue.length && playerColor && currentTurn === playerColor && status === "active") {
          void get().tryExecutePremove();
        }
      },

      tryExecutePremove: async () => {
        const { premoveQueue, board, playerColor, status } = get();
        if (!premoveQueue.length || !playerColor || status !== "active") return false;
        if (get().currentTurn !== playerColor) return false;
        // Validate the head against the fresh position. An illegal head
        // invalidates every later premove (they were planned on top of it),
        // so the whole queue is purged.
        const { getPossibleMoves } = await import("../utils/chessUtils");
        const head = premoveQueue[0];
        const legal = getPossibleMoves(board, head.from, playerColor).some(
          ([r, c]) => r === head.to[0] && c === head.to[1]
        );
        if (!legal) {
          set({ premoveQueue: [], selectedSquare: null });
          try {
            soundService.lowTime();
          } catch { /* ignore audio failures */ }
          return false;
        }
        const premove = get().shiftPremove() ?? head;
        try {
          await get().makeMove(premove.from, premove.to, premove.promotion);
          return true;
        } catch {
          // A rejected move leaves the rest of the plan stale.
          set({ premoveQueue: [] });
          try {
            soundService.lowTime();
          } catch { /* ignore */ }
          return false;
        }
      },

      selectSquare: (pos: [number, number] | null) => set({ selectedSquare: pos }),

      loadMoveHistory: async () => {
        const { gameCode } = get();
        if (!gameCode || _loadingMoves) return;
        _loadingMoves = true;
        try {
          const data = await api.getMoves(gameCode);
          if (data.success) {
            set({ moveHistory: Array.isArray(data.data) ? data.data : [] });
          }
        } catch {
          // Ignore transient fetch failures; next poll/action retries.
        } finally {
          _loadingMoves = false;
        }
      },

      setViewingIndex: (index: number | null) => set({ viewingIndex: index, selectedSquare: null }),

      resignGame: async () => {
        const { gameCode, playerColor } = get();
        if (!gameCode || !playerColor) return;
        const data = await api.resignGame(gameCode, playerColor);
        if (data.success) {
          stopLocalTimer();
          set({
            status: data.data.status,
            winner: data.data.winner ?? null,
            endReason: data.data.end_reason ?? null,
            escrowStatus: data.data.escrow_status ?? null,
          });
        }
      },

      offerDraw: async () => {
        const { gameCode, playerColor, playerAddress } = get();
        if (!gameCode || !playerColor) return;
        const data = await api.offerDraw(gameCode, playerColor, playerAddress ?? undefined);
        if (data.success) {
          set({
            status: data.data.status,
            drawOffer: data.data.draw_offer ?? null,
          });
        }
      },

      acceptDraw: async () => {
        const { gameCode } = get();
        if (!gameCode) return;
        const data = await api.acceptDraw(gameCode);
        if (data.success) {
          stopLocalTimer();
          set({
            status: data.data.status,
            winner: data.data.winner ?? null,
            endReason: data.data.end_reason ?? null,
            escrowStatus: data.data.escrow_status ?? null,
          });
        }
      },

      leaveGame: () => {
        const { gameCode } = get();
        stopLocalTimer();
        if (gameCode) {
          socketService.leaveGame(gameCode);
          socketService.offGameUpdate();
          socketService.offChatMessage();
          socketService.disconnect();
        }
        socketService.offSpectatorCountUpdate?.();
        set({
          gameCode: null,
          playerColor: null,
          playerAddress: null,
          board: [],
          currentTurn: "white",
          status: "",
          secondsLeft: 600,
          timeControlSeconds: 600,
          selectedSquare: null,
          premoveQueue: [],
          moveHistory: [],
          viewingIndex: null,
          wagerAmount: null,
          tokenAddress: null,
          escrowStatus: null,
          escrowCreateTx: null,
          escrowJoinTx: null,
          escrowResolveTx: null,
          chatMessages: [],
          unreadCount: 0,
          chatOpen: false,
          isOpponentMuted: false,
          spectatorCount: 0,
          spectatorList: [],
        });
      },

      reset: () => {
        get().leaveGame();
      },

      loadChatHistory: async () => {
        const { gameCode } = get();
        if (!gameCode) return;
        const data = await api.getChatHistory(gameCode);
        if (data.success) {
          set({ chatMessages: data.data });
        }
      },

      sendChatMessage: (message: string) => {
        const { gameCode, playerColor } = get();
        if (!gameCode || !playerColor) return;
        socketService.sendChatMessage(gameCode, playerColor, message);
      },

      addChatMessage: (msg: ChatMessage) => {
        set((s) => {
          const mutedOpponent =
            s.isOpponentMuted && s.playerColor !== null && msg.playerColor !== s.playerColor;
          return {
            chatMessages: [...s.chatMessages, msg],
            unreadCount: s.chatOpen ? 0 : mutedOpponent ? s.unreadCount : s.unreadCount + 1,
          };
        });
      },

      setChatOpen: (open: boolean) => {
        set({ chatOpen: open, unreadCount: open ? 0 : get().unreadCount });
      },
    }),
    {
      name: "chesster-game",
      partialize: (state) => ({
        puzzleRating: state.puzzleRating,
        puzzleRD: state.puzzleRD,
        puzzleVolatility: state.puzzleVolatility,
        ratedPuzzleIds: state.ratedPuzzleIds,
        gameCode: state.gameCode,
        playerColor: state.playerColor,
        blindfoldMode: state.blindfoldMode,
        isBlindfoldMode: state.isBlindfoldMode,
        isStreamerMode: state.isStreamerMode,
        isHapticsEnabled: state.isHapticsEnabled,
        isMoveConfirmationEnabled: state.isMoveConfirmationEnabled,
        pieceSet: state.pieceSet,
      }),
    }
  )
);

// Hook to manage game notifications (toasts) triggered by state changes
export const useGameNotifications = () => {
  const addToast = useToastStore((s) => s.addToast);
  const status = useGameStore((s) => s.status);
  const winner = useGameStore((s) => s.winner);
  const endReason = useGameStore((s) => s.endReason);
  const playerColor = useGameStore((s) => s.playerColor);
  const gameCode = useGameStore((s) => s.gameCode);
  const inCheck = useGameStore((s) => s.inCheck);
  const currentTurn = useGameStore((s) => s.currentTurn);
  const drawOffer = useGameStore((s) => s.drawOffer);
  const wagerAmount = useGameStore((s) => s.wagerAmount);
  const escrowStatus = useGameStore((s) => s.escrowStatus);
  const fetchGameState = useGameStore((s) => s.fetchGameState);

  useEffect(() => {
    if (status !== "finished") return;

    const won = winner === playerColor;
    const isDraw = winner === "draw";

    if (isDraw) {
      const msg =
        endReason === "stalemate"
          ? "Draw by stalemate!"
          : endReason === "draw_agreed"
            ? "Draw agreed — well played!"
            : endReason === "time"
              ? "Time's up — equal material, it's a draw!"
              : "Game ended in a draw!";
      addToast(msg, "info");
    } else if (won) {
      const msg =
        endReason === "checkmate"
          ? "You won by checkmate!"
          : endReason === "resignation"
            ? "You won — opponent resigned!"
            : endReason === "time"
              ? "Time's up — you had more material!"
              : "You won!";
      addToast(msg, "success");
    } else {
      const msg =
        endReason === "checkmate"
          ? "You lost by checkmate."
          : endReason === "resignation"
            ? "You resigned."
            : endReason === "time"
              ? "Time's up — opponent had more material."
              : "You lost.";
      addToast(msg, "error");
    }
  }, [status, winner, endReason, playerColor, addToast]);

  // Poll for escrow settlement every 3 s until settled or failed
  useEffect(() => {
    if (status !== "finished" || !wagerAmount) return;
    if (escrowStatus === "settled" || escrowStatus === "failed") return;
    const id = setInterval(fetchGameState, 3000);
    return () => clearInterval(id);
  }, [status, wagerAmount, escrowStatus, fetchGameState]);

  useEffect(() => {
    if (inCheck && currentTurn === playerColor && status === "active") {
      addToast("Your king is in check!", "error");
    }
  }, [inCheck, currentTurn, playerColor, status, addToast]);

  useEffect(() => {
    if (drawOffer && drawOffer !== playerColor && status === "active") {
      addToast("Opponent offered a draw", "info");
    }
  }, [drawOffer, playerColor, status, addToast]);

  // Notify this player when the opponent requests a rematch (Issue #254).
  useEffect(() => {
    if (!gameCode || !playerColor) return;
    const handler = (data: { gameCode: string; playerColor: string }) => {
      if (data.gameCode !== gameCode || data.playerColor === playerColor) return;
      addToast("Opponent wants a rematch!", "info");
    };
    socketService.onRematchRequested(handler);
    return () => socketService.offRematchRequested();
  }, [gameCode, playerColor, addToast]);

  // Poll the DB every 3 s while waiting for the opponent to join.
  // Clears automatically when status leaves "waiting".
  useEffect(() => {
    if (status !== "waiting" || !gameCode) return;
    const id = setInterval(fetchGameState, 3000);
    return () => clearInterval(id);
  }, [status, gameCode, fetchGameState]);

  // Poll the DB every 3 s while the game is active so opponent moves are
  // visible even when the Socket.IO game-update is missed/delayed.
  useEffect(() => {
    if (status !== "active" || !gameCode) return;
    const id = setInterval(fetchGameState, 3000);
    return () => clearInterval(id);
  }, [status, gameCode, fetchGameState]);

  // Notify Player 1 the moment their opponent joins.
  const prevStatusRef = useRef(status);
  useEffect(() => {
    if (prevStatusRef.current === "waiting" && status === "active") {
      addToast("Opponent joined — game on!", "success");
    }
    prevStatusRef.current = status;
  }, [status, addToast]);
};

// ── Sound effects hook ────────────────────────────────────────────────────────
export const useSoundEffects = () => {
  const lastMove = useGameStore((s) => s.lastMove);
  const capturedWhite = useGameStore((s) => s.capturedWhite);
  const capturedBlack = useGameStore((s) => s.capturedBlack);
  const status = useGameStore((s) => s.status);
  const inCheck = useGameStore((s) => s.inCheck);
  const playerColor = useGameStore((s) => s.playerColor);
  const orientation = playerColor === "black" ? "black" : "white";

  const prevCapturedRef = useRef(0);
  const prevStatusRef = useRef(status);
  const prevInCheckRef = useRef(false);
  const prevMoveKeyRef = useRef<string | null>(null);

  // Move / capture / castle / promote sounds
  useEffect(() => {
    if (!lastMove) return;

    // Deduplicate: polling sets lastMove to a new object every 3 s even when
    // no move was made. Compare by value so we only beep on a real new move.
    const moveKey = `${lastMove.from[0]},${lastMove.from[1]}-${lastMove.to[0]},${lastMove.to[1]}-${lastMove.piece}`;
    if (moveKey === prevMoveKeyRef.current) return;
    prevMoveKeyRef.current = moveKey;

    const totalCaptured = (capturedWhite?.length ?? 0) + (capturedBlack?.length ?? 0);
    const wasCapture = totalCaptured > prevCapturedRef.current;
    prevCapturedRef.current = totalCaptured;

    const isCastle =
      lastMove.piece.toLowerCase() === "k" && Math.abs(lastMove.to[1] - lastMove.from[1]) === 2;
    const isPromotion =
      lastMove.piece.toLowerCase() === "p" && (lastMove.to[0] === 0 || lastMove.to[0] === 7);
    const toSquare = `${String.fromCharCode(97 + lastMove.to[1])}${8 - lastMove.to[0]}`;

    if (isPromotion) soundService.promote(toSquare, orientation);
    else if (isCastle) soundService.castle(toSquare, orientation);
    else if (wasCapture) soundService.capture(toSquare, orientation);
    else soundService.move(toSquare, orientation);
  }, [lastMove]); // eslint-disable-line react-hooks/exhaustive-deps

  // Check sound — only on transition to in-check
  useEffect(() => {
    if (inCheck && !prevInCheckRef.current && status === "active") {
      soundService.check();
    }
    prevInCheckRef.current = !!inCheck;
  }, [inCheck, status]);

  // Game start / end sounds
  useEffect(() => {
    const prev = prevStatusRef.current;
    if (prev === "waiting" && status === "active") {
      soundService.gameStart();
    }
    if (prev === "active" && status === "finished") {
      const winner = useGameStore.getState().winner;
      setTimeout(() => {
        if (winner === "draw") soundService.draw();
        else soundService.gameEnd();
      }, 300);
    }
    prevStatusRef.current = status;
  }, [status]);
};
