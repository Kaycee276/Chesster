import { applyMove, getPossibleMoves } from "./chessUtils";

/** Maximum number of premoves a player may queue (#898). */
export const MAX_PREMOVES = 3;

export type BoardSquare = [number, number];

/** A speculative move queued during the opponent's turn. Squares are board indices. */
export interface QueuedPremove {
  from: BoardSquare;
  to: BoardSquare;
  promotion?: "q" | "r" | "b" | "n";
}

type Color = "white" | "black";

function isOwnPiece(piece: string, color: Color): boolean {
  if (piece === ".") return false;
  return color === "white" ? piece === piece.toUpperCase() : piece === piece.toLowerCase();
}

/**
 * Returns the board that results from playing every queued premove in order,
 * assuming the opponent's pieces stay where they are. Stops at the first
 * premove that cannot be applied (empty or foreign origin square).
 */
export function projectPremoveBoard(
  board: string[][],
  queue: readonly QueuedPremove[],
  color: Color
): string[][] {
  let projected = board;
  for (const premove of queue) {
    const piece = projected[premove.from[0]]?.[premove.from[1]];
    if (piece === undefined || !isOwnPiece(piece, color)) break;
    projected = applyMove(projected, premove.from, premove.to, premove.promotion).board;
  }
  return projected;
}

/**
 * Whether `from -> to` may be appended to the queue: the queue has room and
 * the move is legal for `color` on the speculative board after all earlier
 * premoves. Own pieces only.
 */
export function canEnqueuePremove(
  board: string[][],
  queue: readonly QueuedPremove[],
  from: BoardSquare,
  to: BoardSquare,
  color: Color
): boolean {
  if (queue.length >= MAX_PREMOVES) return false;
  const projected = projectPremoveBoard(board, queue, color);
  const piece = projected[from[0]]?.[from[1]];
  if (piece === undefined || !isOwnPiece(piece, color)) return false;
  // A square held by our own piece may be occupied by the opponent by the
  // time the premove fires (the classic recapture), so treat it as a capture.
  let target = projected;
  if (isOwnPiece(projected[to[0]][to[1]], color)) {
    target = projected.map((row) => [...row]);
    target[to[0]][to[1]] = color === "white" ? "p" : "P";
  }
  return getPossibleMoves(target, from, color).some(([r, c]) => r === to[0] && c === to[1]);
}

/** Builds a queue entry, defaulting pawn promotions to a queen. */
export function buildPremove(
  board: string[][],
  from: BoardSquare,
  to: BoardSquare
): QueuedPremove {
  const piece = board[from[0]][from[1]];
  const isPromotion = piece.toLowerCase() === "p" && (to[0] === 0 || to[0] === 7);
  return isPromotion ? { from, to, promotion: "q" } : { from, to };
}

/** Whether `square` is the origin of a queued premove, and at which 1-based position. */
export function premoveOrder(
  queue: readonly QueuedPremove[],
  square: BoardSquare,
  role: "from" | "to"
): number | null {
  const index = queue.findIndex((p) => p[role][0] === square[0] && p[role][1] === square[1]);
  return index === -1 ? null : index + 1;
}
