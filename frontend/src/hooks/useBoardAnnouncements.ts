import { useEffect, useRef, useState } from "react";
import { useGameStore } from "../store/gameStore";
import { clockAnnouncement, narrateBoardMove, type BoardMove } from "../utils/boardA11y";
import type { GameState } from "../types/game";

function moveKey(move: BoardMove | null | undefined): string {
  return move ? `${move.piece}:${move.from.join(",")}:${move.to.join(",")}` : "";
}

/** Minimal board snapshot needed to narrate a transition between two positions. */
export interface AnnouncementSnapshot {
  gameCode?: string | null;
  board: string[][];
  lastMove?: BoardMove | null;
  inCheck?: boolean;
  status?: string | null;
  endReason?: string | null;
  winner?: string | null;
  currentTurn?: string | null;
}

function isFinished(status: string | null | undefined): boolean {
  return ["finished", "completed"].includes(String(status ?? "").toLowerCase());
}

/**
 * Pure narration step shared by player and spectator views: describes what
 * changed between two board snapshots (move, check, or game result). Returns
 * an empty string when nothing worth announcing happened, so identical
 * polling/broadcast payloads never repeat an announcement.
 */
export function describeBoardTransition(
  state: AnnouncementSnapshot,
  previous: AnnouncementSnapshot,
): string {
  const move = state.lastMove;
  let moveMessage = "";
  if (move && moveKey(move) !== moveKey(previous.lastMove) && previous.board.length === 8) {
    const destination = previous.board[move.to[0]]?.[move.to[1]];
    const enPassant = move.piece.toLowerCase() === "p" &&
      move.from[1] !== move.to[1] && destination === ".";
    const capturedPiece = enPassant
      ? move.piece === move.piece.toUpperCase() ? "p" : "P"
      : destination && destination !== "." ? destination : undefined;
    const promotedPiece = state.board[move.to[0]]?.[move.to[1]];
    const promotion = move.piece.toLowerCase() === "p" &&
      (move.to[0] === 0 || move.to[0] === 7) && promotedPiece?.toLowerCase() !== "p"
      ? promotedPiece : undefined;
    moveMessage = narrateBoardMove(move, {
      capturedPiece, promotion, inCheck: state.inCheck,
      checkmate: isFinished(state.status) && state.endReason === "checkmate",
    });
  }
  if (state.inCheck && !previous.inCheck && !moveMessage) {
    moveMessage = `Check. ${state.currentTurn} king is in check.`;
  }
  if (isFinished(state.status) && !isFinished(previous.status) && !moveMessage) {
    moveMessage = state.endReason === "checkmate" ? "Checkmate. Game over." :
      state.winner === "draw" ? "Game drawn." : `Game over. ${state.winner ?? "No player"} wins.`;
  }
  return moveMessage;
}

/** React to real game updates; identical polling responses do not repeat announcements. */
export function useBoardAnnouncements() {
  const [messages, setMessages] = useState({ move: "", clock: "" });
  useEffect(() => useGameStore.subscribe((state, previous) => {
    if (state.gameCode !== previous.gameCode) {
      setMessages({ move: "", clock: "" });
      return;
    }
    const moveMessage = describeBoardTransition(state, previous);
    const clockMessage = state.status === "active" && state.currentTurn === previous.currentTurn
      ? clockAnnouncement(previous.secondsLeft, state.secondsLeft, state.currentTurn) : "";
    if (moveMessage || clockMessage) {
      setMessages(current => ({
        move: moveMessage || current.move,
        clock: clockMessage || current.clock,
      }));
    }
  }), []);
  return messages;
}

function snapshotFromGame(game: GameState): AnnouncementSnapshot {
  return {
    board: Array.isArray(game.board_state) ? game.board_state : [],
    lastMove: game.last_move ?? null,
    inCheck: Boolean(game.in_check),
    status: game.status,
    endReason: game.end_reason ?? null,
    winner: game.winner ?? null,
    currentTurn: game.current_turn,
  };
}

/**
 * Spectator variant (Issue #894): narrates moves, checks and results from the
 * released (delayed) broadcast game instead of the player game store, so a
 * screen reader follows exactly what sighted spectators see on the board.
 * When the server payload lacks `last_move`, the optional SAN text of the
 * latest received move is announced instead.
 */
export function useSpectatorAnnouncements(
  game: GameState | null | undefined,
  latestMoveText?: string | null,
): string {
  const [announcement, setAnnouncement] = useState("");
  const previousRef = useRef<AnnouncementSnapshot | null>(null);
  const previousTextRef = useRef<string | null | undefined>(latestMoveText);

  useEffect(() => {
    if (!game) {
      previousRef.current = null;
      return;
    }
    const current = snapshotFromGame(game);
    const previous = previousRef.current;
    previousRef.current = current;
    const textChanged = latestMoveText && latestMoveText !== previousTextRef.current;
    previousTextRef.current = latestMoveText;
    // The first snapshot is the starting position: nothing has "happened" yet.
    if (!previous) return;

    let message = describeBoardTransition(current, previous);
    if (!message && textChanged) {
      const color = current.currentTurn === "white" ? "Black" : "White";
      message = `${color} played ${latestMoveText}${current.inCheck ? ", check" : ""}.`;
    }
    if (message) setAnnouncement(message);
  }, [game, latestMoveText]);

  return announcement;
}
