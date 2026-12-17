import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { type Puzzle, puzzleApi } from "../api/puzzleApi";
import { useToastStore } from "../store/toastStore";
import { Loader2, RotateCcw, Lightbulb, Home, Flame, Check, Trophy, X, RefreshCw, Play, Timer } from "lucide-react";
import { useGameStore } from "../store/gameStore";
import { soundService } from "../services/soundService";
import { usePuzzleStreak } from "../hooks/usePuzzleStreak";
import {
  type PuzzleRushFinishReason,
  type PuzzleRushResult,
  type PuzzleRushVariant,
  usePuzzleRush,
} from "../hooks/usePuzzleRush";
import PromotionModal from "../components/PromotionModal";
import { BOARD_THEMES, useThemeStore, type PieceSetKey } from "../store/themeStore";
import { getPieceGlyph, getPieceSvgDataUri } from "../services/pieceThemeService";
import { getSquareAriaLabel, PIECE_NAMES, squareName } from "../utils/boardA11y";
import { useFocusTrap } from "../hooks/useFocusTrap";

interface PuzzleMove {
  from: [number, number];
  to: [number, number];
  promotion?: string;
}

type PuzzleMode = "daily" | "adaptive" | "rush";

const WHITE_PIECE_STYLE: React.CSSProperties = {
  color: "#ffffff",
  textShadow: "-1.5px -1.5px 0 #000, 1.5px -1.5px 0 #000, -1.5px 1.5px 0 #000, 1.5px 1.5px 0 #000",
  WebkitTextStroke: "0.5px #000",
};

const BLACK_PIECE_STYLE: React.CSSProperties = {
  color: "#111111",
  textShadow: "-1.5px -1.5px 0 #fff, 1.5px -1.5px 0 #fff, -1.5px 1.5px 0 #fff, 1.5px 1.5px 0 #fff",
  WebkitTextStroke: "0.5px #fff",
};

interface PendingDrag {
  row: number;
  col: number;
  piece: string;
  pointerId: number;
  pointerType: string;
  startX: number;
  startY: number;
}

interface DragState {
  from: [number, number];
  piece: string;
  pointerId: number;
  pointerType: string;
  x: number;
  y: number;
}

function PuzzlePiece({
  piece,
  pieceSet,
  testId,
  sizePx,
}: {
  piece: string;
  pieceSet: PieceSetKey;
  testId?: string;
  sizePx?: number;
}) {
  const [assetFailed, setAssetFailed] = useState(false);
  const svgUri = useMemo(() => getPieceSvgDataUri(pieceSet, piece), [pieceSet, piece]);
  const glyph = getPieceGlyph(pieceSet, piece);
  const colorName = piece === piece.toUpperCase() ? "White" : "Black";
  const label = `${colorName} ${PIECE_NAMES[piece.toLowerCase()] ?? "piece"}`;
  const defaultSize = sizePx ?? 40;

  if (assetFailed || !svgUri) {
    return (
      <span
        data-testid={testId}
        data-piece={piece}
        data-piece-set={pieceSet}
        data-fallback="true"
        role="img"
        aria-label={label}
        className="leading-none pointer-events-none select-none"
        style={{
          fontSize: `${defaultSize * 0.92}px`,
          ...(piece === piece.toUpperCase() ? WHITE_PIECE_STYLE : BLACK_PIECE_STYLE),
        }}
      >
        {glyph}
      </span>
    );
  }

  return (
    <img
      data-testid={testId}
      data-piece={piece}
      data-piece-set={pieceSet}
      src={svgUri}
      alt={label}
      draggable={false}
      onError={() => setAssetFailed(true)}
      className="pointer-events-none select-none"
      style={{ width: defaultSize, height: defaultSize }}
    />
  );
}

/**
 * Parse FEN notation and convert to board array (8x8).
 * Returns the piece placement part as a string[][] matching our board representation.
 */
function fenToBoard(fen: string): string[][] {
  const rows = fen.split(" ")[0].split("/");
  return rows.map((row) => {
    const result: string[] = [];
    for (const char of row) {
      if (/\d/.test(char)) {
        result.push(...Array(parseInt(char, 10)).fill("."));
      } else {
        result.push(char);
      }
    }
    return result;
  });
}

/**
 * Apply a move to the board: remove piece from 'from', place at 'to'.
 * Handles promotion if specified.
 */
function applyMove(board: string[][], move: PuzzleMove): string[][] {
  const newBoard = board.map((row) => [...row]);
  const piece = newBoard[move.from[0]][move.from[1]];

  // Remove piece from source
  newBoard[move.from[0]][move.from[1]] = ".";

  // Place piece at destination (apply promotion if needed)
  if (move.promotion) {
    newBoard[move.to[0]][move.to[1]] = move.promotion;
  } else {
    newBoard[move.to[0]][move.to[1]] = piece;
  }

  return newBoard;
}

function normalizePromotionPiece(piece: string, promotion: string): string {
  return piece === piece.toUpperCase() ? promotion.toUpperCase() : promotion.toLowerCase();
}

function PuzzleBoard({
  board,
  onMove,
  highlightedSquare,
  lastMove,
  orientation,
  interactive = true,
}: {
  board: string[][];
  onMove: (from: [number, number], to: [number, number], promotion?: string) => void;
  highlightedSquare?: [number, number] | null;
  lastMove?: { from: [number, number]; to: [number, number] } | null;
  orientation: "white" | "black";
  interactive?: boolean;
}) {
  const boardWrapperRef = useRef<HTMLDivElement>(null);
  const boardGridRef = useRef<HTMLDivElement>(null);
  const [boardPx, setBoardPx] = useState(400);
  const [selectedSquare, setSelectedSquare] = useState<[number, number] | null>(null);
  const [dragState, setDragState] = useState<DragState | null>(null);
  const [hoveredSquare, setHoveredSquare] = useState<[number, number] | null>(null);
  const pendingDragRef = useRef<PendingDrag | null>(null);
  const suppressClickRef = useRef(false);
  const boardThemeKey = useThemeStore((state) => state.boardTheme);
  const pieceSet = useThemeStore((state) => state.pieceSet);
  const boardTheme = BOARD_THEMES.find((theme) => theme.key === boardThemeKey) ?? BOARD_THEMES[0];
  const hasPointerEvents = typeof window !== "undefined" && "PointerEvent" in window;
  const dragThresholdPx = 6;

  useEffect(() => {
    const el = boardWrapperRef.current;
    if (!el) return;
    const update = () => {
      const size = Math.min(el.clientWidth, el.clientHeight);
      setBoardPx(size > 0 ? size : 400);
    };
    const obs = new ResizeObserver(update);
    obs.observe(el);
    update();
    return () => obs.disconnect();
  }, []);

  const sameSquare = (first: [number, number] | null, second: [number, number] | null) =>
    Boolean(first && second && first[0] === second[0] && first[1] === second[1]);

  const squareFromPoint = (clientX: number, clientY: number): [number, number] | null => {
    const rect = boardGridRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    if (x < 0 || y < 0 || x >= rect.width || y >= rect.height) return null;
    const displayCol = Math.min(7, Math.floor((x / rect.width) * 8));
    const displayRow = Math.min(7, Math.floor((y / rect.height) * 8));
    return orientation === "black"
      ? [7 - displayRow, 7 - displayCol]
      : [displayRow, displayCol];
  };

  const squareFromTarget = (target: EventTarget | null): [number, number] | null => {
    if (!(target instanceof Element)) return null;
    const square = target.closest<HTMLElement>("[data-puzzle-row][data-puzzle-col]");
    if (!square || !boardGridRef.current?.contains(square)) return null;
    return [Number(square.dataset.puzzleRow), Number(square.dataset.puzzleCol)];
  };

  const resolveDropSquare = (clientX: number, clientY: number, target: EventTarget | null) =>
    squareFromPoint(clientX, clientY) ?? squareFromTarget(target);

  const handleSquareClick = (row: number, col: number) => {
    if (!interactive) return;
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    if (!selectedSquare) {
      if (board[row][col] !== ".") {
        setSelectedSquare([row, col]);
      }
    } else {
      if (selectedSquare[0] === row && selectedSquare[1] === col) {
        setSelectedSquare(null);
      } else {
        onMove(selectedSquare, [row, col]);
        setSelectedSquare(null);
      }
    }
  };

  const handlePointerDown = (event: React.PointerEvent, row: number, col: number) => {
    if (!interactive || (event.pointerType === "mouse" && event.button !== 0)) return;
    const piece = board[row][col];
    if (!piece || piece === ".") return;
    pendingDragRef.current = {
      row,
      col,
      piece,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      startX: event.clientX,
      startY: event.clientY,
    };
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const pending = pendingDragRef.current;
    if (pending && pending.pointerId === event.pointerId && !dragState) {
      const distance = Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY);
      if (distance >= dragThresholdPx) {
        event.currentTarget.setPointerCapture?.(event.pointerId);
        pendingDragRef.current = null;
        setSelectedSquare([pending.row, pending.col]);
        setDragState({
          from: [pending.row, pending.col],
          piece: pending.piece,
          pointerId: pending.pointerId,
          pointerType: pending.pointerType,
          x: event.clientX,
          y: event.clientY,
        });
        setHoveredSquare(squareFromPoint(event.clientX, event.clientY) ?? squareFromTarget(event.target));
      }
      return;
    }

    if (dragState && dragState.pointerId === event.pointerId) {
      setDragState((previous) =>
        previous ? { ...previous, x: event.clientX, y: event.clientY } : previous
      );
      const nextSquare = squareFromPoint(event.clientX, event.clientY) ?? squareFromTarget(event.target);
      setHoveredSquare((previous) => (sameSquare(previous, nextSquare) ? previous : nextSquare));
    }
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const pending = pendingDragRef.current;
    if (pending?.pointerId === event.pointerId) pendingDragRef.current = null;
    if (!dragState || dragState.pointerId !== event.pointerId) return;

    const from = dragState.from;
    const target = resolveDropSquare(event.clientX, event.clientY, event.target);
    setDragState(null);
    setHoveredSquare(null);
    setSelectedSquare(null);
    suppressClickRef.current = true;
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);
    if (!target || sameSquare(from, target)) return;
    onMove(from, target);
  };

  const handlePointerCancel = (event: React.PointerEvent<HTMLDivElement>) => {
    if (pendingDragRef.current?.pointerId === event.pointerId) pendingDragRef.current = null;
    if (dragState?.pointerId === event.pointerId) {
      setDragState(null);
      setHoveredSquare(null);
    }
  };

  const handleTouchStart = (event: React.TouchEvent, row: number, col: number) => {
    if (hasPointerEvents || !interactive) return;
    const piece = board[row][col];
    const touch = event.touches[0];
    if (!piece || piece === "." || !touch) return;
    event.preventDefault();
    setSelectedSquare([row, col]);
    setDragState({
      from: [row, col],
      piece,
      pointerId: -1,
      pointerType: "touch",
      x: touch.clientX,
      y: touch.clientY,
    });
    setHoveredSquare(squareFromPoint(touch.clientX, touch.clientY));
  };

  const handleTouchMove = (event: React.TouchEvent<HTMLDivElement>) => {
    if (hasPointerEvents || !dragState) return;
    const touch = event.touches[0];
    if (!touch) return;
    event.preventDefault();
    setDragState((previous) =>
      previous ? { ...previous, x: touch.clientX, y: touch.clientY } : previous
    );
    const nextSquare = squareFromPoint(touch.clientX, touch.clientY) ?? squareFromTarget(event.target);
    setHoveredSquare((previous) => (sameSquare(previous, nextSquare) ? previous : nextSquare));
  };

  const handleTouchEnd = (event: React.TouchEvent<HTMLDivElement>) => {
    if (hasPointerEvents || !dragState) return;
    event.preventDefault();
    const from = dragState.from;
    const touch = event.changedTouches[0];
    const target = touch
      ? resolveDropSquare(touch.clientX, touch.clientY, event.target)
      : squareFromTarget(event.target);
    setDragState(null);
    setHoveredSquare(null);
    setSelectedSquare(null);
    if (!target || sameSquare(from, target)) return;
    onMove(from, target);
  };

  const isSelected = (row: number, col: number) =>
    selectedSquare && selectedSquare[0] === row && selectedSquare[1] === col;

  const isHighlighted = (row: number, col: number) =>
    highlightedSquare && highlightedSquare[0] === row && highlightedSquare[1] === col;

  const isLastMoveSquare = (row: number, col: number) =>
    lastMove &&
    ((row === lastMove.from[0] && col === lastMove.from[1]) ||
      (row === lastMove.to[0] && col === lastMove.to[1]));

  const pieceSize = boardPx > 0 ? (boardPx / 8) * 0.82 : 40;

  return (
    <div
      ref={boardWrapperRef}
      className="relative flex-1 min-h-0 min-w-0 flex items-center justify-center overflow-hidden"
    >
      {boardPx > 0 && (
        <div
          ref={boardGridRef}
          data-testid="puzzle-board"
          data-orientation={orientation}
          className="rounded-sm overflow-hidden shadow-2xl"
          style={
            {
              width: boardPx,
              height: boardPx,
              display: "grid",
              gridTemplateColumns: "repeat(8, 1fr)",
              gridTemplateRows: "repeat(8, 1fr)",
              "--board-size": `${boardPx}px`,
              touchAction: "none",
            } as React.CSSProperties
          }
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
        >
          {Array.from({ length: 8 }, (_, displayRowIndex) =>
            Array.from({ length: 8 }, (_, displayColIndex) => {
              const rowIndex = orientation === "black" ? 7 - displayRowIndex : displayRowIndex;
              const colIndex = orientation === "black" ? 7 - displayColIndex : displayColIndex;
              const piece = board[rowIndex]?.[colIndex] ?? ".";
              const isLight = (rowIndex + colIndex) % 2 === 0;
              const selected = isSelected(rowIndex, colIndex);
              const highlighted = isHighlighted(rowIndex, colIndex);
              const lastMove_ = isLastMoveSquare(rowIndex, colIndex);
              const dragSource = sameSquare(dragState?.from ?? null, [rowIndex, colIndex]);
              const dropTarget = sameSquare(hoveredSquare, [rowIndex, colIndex]);

              return (
                <div
                  key={`${rowIndex}-${colIndex}`}
                  data-testid={`puzzle-square-${rowIndex}-${colIndex}`}
                  data-puzzle-row={rowIndex}
                  data-puzzle-col={colIndex}
                  data-display-row={displayRowIndex}
                  data-display-col={displayColIndex}
                  role="button"
                  tabIndex={0}
                  aria-label={getSquareAriaLabel(squareName(rowIndex, colIndex), piece, selected === true)}
                  className={`relative flex items-center justify-center transition-[filter] hover:brightness-110 ${
                    interactive && piece !== "." ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"
                  }`}
                  style={{ backgroundColor: isLight ? boardTheme.light : boardTheme.dark }}
                  onClick={() => handleSquareClick(rowIndex, colIndex)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      handleSquareClick(rowIndex, colIndex);
                    }
                  }}
                  onPointerDown={(event) => handlePointerDown(event, rowIndex, colIndex)}
                  onTouchStart={(event) => handleTouchStart(event, rowIndex, colIndex)}
                >
                  {(selected || lastMove_) && (
                    <span
                      aria-hidden="true"
                      className={`absolute inset-0 pointer-events-none ${
                        selected ? "bg-yellow-400/70" : "bg-yellow-300/45"
                      }`}
                    />
                  )}
                  {highlighted && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-0 pointer-events-none ring-4 ring-blue-400 ring-inset z-20"
                    />
                  )}
                  {dropTarget && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-0 pointer-events-none ring-2 ring-emerald-400 ring-inset z-20"
                    />
                  )}
                  {piece !== "." && (
                    <span className="relative z-10 flex items-center justify-center" style={{ opacity: dragSource ? 0.35 : 1 }}>
                      <PuzzlePiece
                        piece={piece}
                        pieceSet={pieceSet}
                        testId={`puzzle-piece-${rowIndex}-${colIndex}`}
                        sizePx={pieceSize}
                      />
                    </span>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
      {dragState && boardPx > 0 && (
        <div
          data-testid="puzzle-drag-ghost"
          className="fixed pointer-events-none z-50"
          style={{
            left: dragState.x,
            top: dragState.y,
            transform: "translate(-50%, -50%) scale(1.08)",
            filter: "drop-shadow(0 8px 12px rgba(0, 0, 0, 0.45))",
          }}
        >
          <PuzzlePiece piece={dragState.piece} pieceSet={pieceSet} sizePx={pieceSize} />
        </div>
      )}
    </div>
  );
}

function Confetti() {
  useEffect(() => {
    // Simple CSS-based confetti animation
    const canvas = document.createElement("canvas");
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    canvas.style.position = "fixed";
    canvas.style.top = "0";
    canvas.style.left = "0";
    canvas.style.pointerEvents = "none";
    canvas.style.zIndex = "9999";
    document.body.appendChild(canvas);

    const ctx = canvas.getContext("2d");
    if (!ctx) {
      document.body.removeChild(canvas);
      return;
    }

    const confetti: Array<{
      x: number;
      y: number;
      vx: number;
      vy: number;
      size: number;
      color: string;
    }> = [];

    for (let i = 0; i < 100; i++) {
      confetti.push({
        x: Math.random() * canvas.width,
        y: Math.random() * canvas.height * 0.5 - canvas.height,
        vx: (Math.random() - 0.5) * 8,
        vy: Math.random() * 4 + 4,
        size: Math.random() * 4 + 2,
        color: ["#FFD700", "#FFA500", "#FF6347", "#00BFFF", "#32CD32"][
          Math.floor(Math.random() * 5)
        ],
      });
    }

    let animationId: number;
    const animate = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      for (const c of confetti) {
        c.y += c.vy;
        c.vy += 0.1; // gravity
        c.x += c.vx;

        if (c.y > canvas.height) continue;

        ctx.fillStyle = c.color;
        ctx.beginPath();
        ctx.arc(c.x, c.y, c.size, 0, Math.PI * 2);
        ctx.fill();
      }

      if (confetti.some((c) => c.y < canvas.height)) {
        animationId = requestAnimationFrame(animate);
      } else {
        document.body.removeChild(canvas);
      }
    };

    animationId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(animationId);
      if (document.body.contains(canvas)) {
        document.body.removeChild(canvas);
      }
    };
  }, []);

  return null;
}

const PUZZLE_MODES: Array<{ key: PuzzleMode; label: string }> = [
  { key: "daily", label: "Daily" },
  { key: "adaptive", label: "Adaptive" },
  { key: "rush", label: "Puzzle Rush" },
];

function PuzzleModeSwitcher({
  mode,
  onChange,
}: {
  mode: PuzzleMode;
  onChange: (mode: PuzzleMode) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Puzzle mode"
      className="self-start inline-flex items-center gap-1 rounded-lg border border-(--border) bg-(--bg-secondary) p-1"
    >
      {PUZZLE_MODES.map((item) => (
        <button
          key={item.key}
          type="button"
          aria-pressed={mode === item.key}
          onClick={() => onChange(item.key)}
          className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
            mode === item.key
              ? "bg-(--accent-primary) text-white"
              : "text-(--text-secondary) hover:bg-(--bg-tertiary) hover:text-(--text)"
          }`}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

function formatRushTime(ms: number | null): string {
  if (ms === null) return "∞";
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function PuzzleRushSummaryModal({
  history,
  score,
  personalBest,
  isNewBest,
  finishReason,
  variant,
  onPlayAgain,
  onClose,
}: {
  history: PuzzleRushResult[];
  score: number;
  personalBest: number;
  isNewBest: boolean;
  finishReason: PuzzleRushFinishReason | null;
  variant: PuzzleRushVariant;
  onPlayAgain: () => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, true);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const reasonLabel =
    finishReason === "time_expired"
      ? "Time is up"
      : finishReason === "three_strikes"
        ? "Three strikes"
        : "Run ended";
  const variantLabel = variant === "blitz_3m" ? "3-Minute Blitz" : "Survival";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="puzzle-rush-summary-title"
        className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-(--border) bg-(--bg-secondary) shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-(--border) p-4">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-widest text-(--text-tertiary)">
              {variantLabel}
            </p>
            <h2 id="puzzle-rush-summary-title" className="text-xl font-bold text-(--text)">
              Puzzle Rush results
            </h2>
            <p className="mt-0.5 text-xs text-(--text-secondary)">{reasonLabel}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close results"
            className="rounded-lg p-1.5 text-(--text-tertiary) transition-colors hover:bg-(--bg-tertiary) hover:text-(--text)"
          >
            <X size={16} />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2 p-4">
          <div className="rounded-xl border border-(--border) bg-(--bg) p-3">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-(--text-tertiary)">
              Score
            </p>
            <p data-testid="rush-summary-score" className="text-2xl font-bold text-(--text)">
              {score}
            </p>
          </div>
          <div className="rounded-xl border border-(--border) bg-(--bg) p-3">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-(--text-tertiary)">
              Personal best
            </p>
            <p data-testid="rush-summary-best" className="text-2xl font-bold text-amber-400">
              {personalBest}
            </p>
          </div>
        </div>

        {isNewBest && (
          <div className="mx-4 mb-3 flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-2 text-sm font-semibold text-amber-300">
            <Trophy size={15} />
            New personal best!
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-2">
          {history.length === 0 ? (
            <p className="rounded-xl border border-dashed border-(--border) p-6 text-center text-sm text-(--text-tertiary)">
              No puzzles attempted this run.
            </p>
          ) : (
            <ul className="flex flex-col gap-1.5" aria-label="Attempted puzzles">
              {history.map((entry, index) => (
                <li
                  key={`${entry.puzzleId}-${index}`}
                  className="flex items-center gap-3 rounded-xl border border-(--border) bg-(--bg) px-3 py-2 text-xs"
                >
                  <span
                    className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-bold ${
                      entry.solved
                        ? "bg-green-500/20 text-green-400"
                        : "bg-red-500/20 text-red-400"
                    }`}
                  >
                    {entry.solved ? "✓" : "✗"}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold text-(--text)">
                      Puzzle {index + 1} · {entry.rating}
                    </p>
                    <p className="text-(--text-tertiary)">
                      {(entry.timeSpentMs / 1000).toFixed(1)}s
                    </p>
                  </div>
                  {!entry.solved && (
                    <Link
                      to={`/analysis?fen=${encodeURIComponent(entry.fen)}`}
                      className="shrink-0 rounded-lg border border-(--border) px-2 py-1 font-semibold text-(--accent-primary) transition-colors hover:border-(--accent-primary)/60 hover:bg-(--bg-tertiary)"
                    >
                      Review in Analysis
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex gap-2 border-t border-(--border) p-4">
          <button
            type="button"
            onClick={onPlayAgain}
            className="flex flex-1 items-center justify-center gap-2 rounded-lg bg-(--accent-primary) px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-(--accent-dark)"
          >
            <Play size={14} />
            Play again
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-(--border) px-4 py-2 text-sm font-semibold text-(--text-secondary) transition-colors hover:bg-(--bg-tertiary) hover:text-(--text)"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

function PuzzleRushMode({ onModeChange }: { onModeChange: (mode: PuzzleMode) => void }) {
  const { addToast } = useToastStore();
  const rush = usePuzzleRush();
  const [board, setBoard] = useState<string[][]>([]);
  const [moveStep, setMoveStep] = useState(0);
  const [lastMove, setLastMove] = useState<{
    from: [number, number];
    to: [number, number];
  } | null>(null);
  const [boardFlipped, setBoardFlipped] = useState(false);
  const [promotionPending, setPromotionPending] = useState<{
    from: [number, number];
    to: [number, number];
  } | null>(null);
  const [renderedPuzzleId, setRenderedPuzzleId] = useState<string | null>(null);
  const replyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const currentPuzzle = rush.currentPuzzle;
  if ((currentPuzzle?.id ?? null) !== renderedPuzzleId) {
    setRenderedPuzzleId(currentPuzzle?.id ?? null);
    setBoard(currentPuzzle ? fenToBoard(currentPuzzle.fen) : []);
    setMoveStep(0);
    setLastMove(null);
    setBoardFlipped(false);
    setPromotionPending(null);
  }

  const clearReplyTimer = useCallback(() => {
    if (replyTimerRef.current !== null) clearTimeout(replyTimerRef.current);
    replyTimerRef.current = null;
  }, []);

  useEffect(() => () => clearReplyTimer(), [clearReplyTimer, currentPuzzle?.id]);
  useEffect(() => {
    if (rush.status !== "running") clearReplyTimer();
  }, [rush.status, clearReplyTimer]);

  const handleMove = (from: [number, number], to: [number, number], promotion?: string) => {
    if (!currentPuzzle || rush.status !== "running" || moveStep % 2 !== 0 || promotionPending) return;
    const expectedMove = currentPuzzle.solution[moveStep];
    if (!expectedMove) return;

    const moveMatches =
      expectedMove.from[0] === from[0] &&
      expectedMove.from[1] === from[1] &&
      expectedMove.to[0] === to[0] &&
      expectedMove.to[1] === to[1];
    if (!moveMatches) {
      rush.recordIncorrectMove();
      soundService.playAlert();
      addToast("Strike! Incorrect move.", "error");
      return;
    }

    const movingPiece = board[from[0]]?.[from[1]] ?? ".";
    const needsPromotion = movingPiece.toLowerCase() === "p" && (to[0] === 0 || to[0] === 7);
    if (needsPromotion && !promotion) {
      setPromotionPending({ from, to });
      return;
    }
    if (
      expectedMove.promotion &&
      promotion &&
      expectedMove.promotion.toLowerCase() !== promotion.toLowerCase()
    ) {
      rush.recordIncorrectMove();
      soundService.playAlert();
      addToast("Strike! Incorrect promotion.", "error");
      return;
    }

    const normalizedPromotion = promotion
      ? normalizePromotionPiece(movingPiece, promotion)
      : expectedMove.promotion
        ? normalizePromotionPiece(movingPiece, expectedMove.promotion)
        : undefined;
    const nextBoard = applyMove(board, {
      from,
      to,
      ...(normalizedPromotion ? { promotion: normalizedPromotion } : {}),
    });
    const nextStep = moveStep + 1;
    setBoard(nextBoard);
    setLastMove({ from, to });
    setMoveStep(nextStep);

    if (nextStep >= currentPuzzle.solution.length) {
      rush.solveCurrentPuzzle();
      soundService.brilliant();
      addToast("Puzzle solved!", "success");
      return;
    }

    const opponentMove = currentPuzzle.solution[nextStep];
    clearReplyTimer();
    replyTimerRef.current = setTimeout(() => {
      const opponentPiece = nextBoard[opponentMove.from[0]]?.[opponentMove.from[1]] ?? ".";
      const opponentPromotion = opponentMove.promotion
        ? normalizePromotionPiece(opponentPiece, opponentMove.promotion)
        : undefined;
      const boardAfterOpponent = applyMove(nextBoard, {
        ...opponentMove,
        ...(opponentPromotion ? { promotion: opponentPromotion } : {}),
      });
      setBoard(boardAfterOpponent);
      setLastMove({ from: opponentMove.from, to: opponentMove.to });
      setMoveStep(nextStep + 1);
      if (nextStep + 1 >= currentPuzzle.solution.length) {
        rush.solveCurrentPuzzle();
        soundService.brilliant();
        addToast("Puzzle solved!", "success");
      }
      replyTimerRef.current = null;
    }, 300);
  };

  const handlePromotionSelect = (piece: string) => {
    if (!promotionPending) return;
    const pending = promotionPending;
    setPromotionPending(null);
    handleMove(pending.from, pending.to, piece);
  };

  const startRun = () => {
    clearReplyTimer();
    rush.start(rush.variant);
  };

  const playAgain = () => {
    clearReplyTimer();
    rush.start(rush.variant);
  };

  const closeSummary = () => {
    clearReplyTimer();
    rush.reset();
  };

  const boardOrientation: "white" | "black" =
    currentPuzzle && (currentPuzzle.sideToMove === "black") !== boardFlipped ? "black" : "white";
  const promotionPiece = promotionPending
    ? board[promotionPending.from[0]]?.[promotionPending.from[1]] ?? "."
    : ".";
  const promotionColor: "white" | "black" =
    promotionPiece === promotionPiece.toUpperCase() ? "white" : "black";
  const isUsersTurn = moveStep % 2 === 0;

  return (
    <div className="h-dvh w-dvw select-none overflow-hidden flex flex-col gap-1 bg-(--bg) p-1">
      <div className="flex shrink-0 items-center justify-between gap-2">
        <PuzzleModeSwitcher mode="rush" onChange={onModeChange} />
        <span className="hidden text-[10px] font-semibold uppercase tracking-widest text-(--text-tertiary) sm:inline">
          Puzzle Rush
        </span>
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-(--border) bg-(--bg-secondary) px-3 py-2">
        <div className="flex items-center gap-3">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-widest text-(--text-tertiary)">
              Score
            </p>
            <p className="text-lg font-bold leading-none text-(--text)">
              <span data-testid="rush-score">{rush.score}</span>
            </p>
          </div>
          <div className="h-7 w-px bg-(--border)" />
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-widest text-(--text-tertiary)">
              Best
            </p>
            <p className="text-lg font-bold leading-none text-amber-400">
              <span data-testid="rush-best">{rush.personalBest}</span>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <div
            role="img"
            aria-label={`Strikes: ${rush.strikes} of 3`}
            className="flex items-center gap-1 rounded-lg border border-(--border) bg-(--bg) px-2 py-1"
          >
            {[0, 1, 2].map((index) => (
              <span
                key={index}
                data-testid={`rush-strike-${index}`}
                aria-hidden="true"
                className={`text-sm font-black leading-none ${
                  index < rush.strikes ? "text-red-400" : "text-(--text-tertiary) opacity-35"
                }`}
              >
                ✗
              </span>
            ))}
          </div>
          <div
            data-testid="rush-timer"
            aria-label="Time remaining"
            className="flex items-center gap-1 font-mono text-sm font-bold text-(--text)"
          >
            <Timer size={14} className="text-(--text-tertiary)" />
            {formatRushTime(rush.remainingMs)}
          </div>
        </div>
      </div>

      {rush.status === "idle" && (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 rounded-xl border border-(--border) bg-(--bg-secondary) p-6 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-orange-500/15 text-orange-400">
            <Flame size={28} />
          </div>
          <div className="max-w-md">
            <h1 className="text-2xl font-bold text-(--text)">Puzzle Rush</h1>
            <p className="mt-2 text-sm text-(--text-secondary)">
              Solve puzzles at increasing difficulty before time runs out. Three mistakes end the run.
            </p>
          </div>
          <div role="group" aria-label="Puzzle Rush variant" className="flex flex-wrap justify-center gap-1 rounded-lg border border-(--border) bg-(--bg) p-1">
            <button
              type="button"
              aria-pressed={rush.variant === "blitz_3m"}
              onClick={() => rush.setVariant("blitz_3m")}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                rush.variant === "blitz_3m"
                  ? "bg-(--accent-primary) text-white"
                  : "text-(--text-secondary) hover:bg-(--bg-tertiary) hover:text-(--text)"
              }`}
            >
              3-Minute Blitz
            </button>
            <button
              type="button"
              aria-pressed={rush.variant === "survival"}
              onClick={() => rush.setVariant("survival")}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                rush.variant === "survival"
                  ? "bg-(--accent-primary) text-white"
                  : "text-(--text-secondary) hover:bg-(--bg-tertiary) hover:text-(--text)"
              }`}
            >
              Survival (No Timer)
            </button>
          </div>
          <button
            type="button"
            onClick={startRun}
            className="flex items-center gap-2 rounded-lg bg-(--accent-primary) px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-(--accent-dark)"
          >
            <Play size={16} />
            Start {rush.variant === "blitz_3m" ? "3-Minute Blitz" : "Survival"}
          </button>
        </div>
      )}

      {rush.status !== "idle" && (
        <>
          <div className="flex shrink-0 items-center gap-1 overflow-x-auto rounded-xl border border-(--border) bg-(--bg-secondary) px-2 py-1.5">
            <span className="mr-1 shrink-0 text-[10px] font-semibold uppercase tracking-wider text-(--text-tertiary)">
              Run:
            </span>
            {rush.history.length === 0 ? (
              <span className="text-[11px] text-(--text-tertiary)">No puzzles completed yet</span>
            ) : (
              rush.history.map((entry, index) => (
                <span
                  key={`${entry.puzzleId}-${index}`}
                  title={`Puzzle ${index + 1}: ${entry.solved ? "Solved" : "Missed"}`}
                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[10px] font-bold ${
                    entry.solved
                      ? "bg-green-500/20 text-green-400"
                      : "bg-red-500/20 text-red-400"
                  }`}
                >
                  {entry.solved ? "✓" : "✗"}
                </span>
              ))
            )}
          </div>

          {rush.error && !currentPuzzle && (
            <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
              <p className="text-sm text-(--text-secondary)">{rush.error}</p>
              <button
                type="button"
                onClick={rush.retry}
                className="rounded-lg bg-(--accent-primary) px-4 py-2 text-sm font-semibold text-white"
              >
                Try again
              </button>
            </div>
          )}

          {rush.isLoading && !currentPuzzle && (
            <div className="flex flex-1 flex-col items-center justify-center gap-3">
              <Loader2 size={28} className="animate-spin text-(--text-secondary)" />
              <p className="text-sm text-(--text-secondary)">Loading next puzzle…</p>
            </div>
          )}

          {currentPuzzle && board.length === 8 && (
            <>
              <div className="flex shrink-0 items-center justify-between gap-2 px-2 text-xs">
                <p className="font-bold text-(--text)">
                  Puzzle: <span data-testid="rush-puzzle-rating">{currentPuzzle.rating}</span>
                </p>
                <p className="font-semibold uppercase tracking-widest text-(--text-tertiary)">
                  {currentPuzzle.sideToMove === "white" ? "White to move" : "Black to move"}
                </p>
              </div>
              <PuzzleBoard
                board={board}
                onMove={handleMove}
                lastMove={lastMove}
                orientation={boardOrientation}
                interactive={rush.status === "running" && isUsersTurn && !promotionPending}
              />
            </>
          )}

          {promotionPending && (
            <PromotionModal
              color={promotionColor}
              onSelect={handlePromotionSelect}
              onCancel={() => setPromotionPending(null)}
            />
          )}

          {rush.status === "running" && (
            <div className="flex h-10 shrink-0 items-center justify-between gap-2 rounded-xl border border-(--border) bg-(--bg-secondary) px-3">
              <button
                type="button"
                onClick={() => setBoardFlipped((flipped) => !flipped)}
                title="Flip board"
                aria-label="Flip board orientation"
                aria-pressed={boardFlipped}
                className="rounded-lg p-1.5 text-(--text-tertiary) transition-colors hover:bg-(--bg-tertiary) hover:text-(--text)"
              >
                <RefreshCw size={13} />
              </button>
              <span className="text-xs italic text-(--text-tertiary)">
                {isUsersTurn ? "Your turn" : "Opponent's turn"}
              </span>
              <button
                type="button"
                onClick={() => {
                  clearReplyTimer();
                  rush.finishRun();
                }}
                className="rounded-lg border border-(--border) px-3 py-1 text-xs font-semibold text-(--text-secondary) transition-colors hover:bg-(--bg-tertiary) hover:text-(--text)"
              >
                End run
              </button>
            </div>
          )}
        </>
      )}

      {rush.status === "finished" && (
        <PuzzleRushSummaryModal
          history={rush.history}
          score={rush.score}
          personalBest={rush.personalBest}
          isNewBest={rush.isNewBest}
          finishReason={rush.finishReason}
          variant={rush.variant}
          onPlayAgain={playAgain}
          onClose={closeSummary}
        />
      )}
    </div>
  );
}

export default function PuzzlePage() {
  const navigate = useNavigate();
  const { addToast } = useToastStore();
  const [mode, setMode] = useState<PuzzleMode>("adaptive");

  const puzzleRating = useGameStore((s) => s.puzzleRating);
  const updatePuzzleRating = useGameStore((s) => s.updatePuzzleRating);
  const [ratingChange, setRatingChange] = useState<number | null>(null);
  const [puzzle, setPuzzle] = useState<Puzzle | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const {
    currentStreak,
    longestStreak,
    solvedToday,
    weeklyDays,
    isNewBestStreak,
    recordPuzzleSolved,
    dismissNewBestStreak,
  } = usePuzzleStreak();

  const [board, setBoard] = useState<string[][]>([]);
  const [moveStep, setMoveStep] = useState(0);
  const [status, setStatus] = useState<"solving" | "correct" | "failed">("solving");
  const [hintShown, setHintShown] = useState(false);
  const [lastMove, setLastMove] = useState<{
    from: [number, number];
    to: [number, number];
  } | null>(null);
  const [boardFlipped, setBoardFlipped] = useState(false);
  const [promotionPending, setPromotionPending] = useState<{
    from: [number, number];
    to: [number, number];
  } | null>(null);

  const autoReplyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showConfetti, setShowConfetti] = useState(false);

  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const movePendingRef = useRef(false);

  const clearTimers = useCallback(() => {
    for (const timer of [autoReplyTimerRef, retryTimerRef, hintTimerRef]) {
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
    }
    movePendingRef.current = false;
  }, []);

  const fetchPuzzle = useCallback(async (excludeId?: string, requestedMode: PuzzleMode = mode) => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    clearTimers();
    setLoading(true);
    setError(null);
    try {
      let p: Puzzle;
      if (requestedMode === "daily" && typeof puzzleApi.fetchDailyPuzzle === "function") {
        const daily = await puzzleApi.fetchDailyPuzzle(controller.signal);
        if (controller.signal.aborted) return;
        if (daily?.solution?.length) {
          p = daily;
        } else {
          p = await puzzleApi.fetchAdaptivePuzzle(
            daily?.rating ?? useGameStore.getState().puzzleRating,
            excludeId,
            controller.signal,
          );
        }
      } else {
        p = await puzzleApi.fetchAdaptivePuzzle(
          useGameStore.getState().puzzleRating,
          excludeId,
          controller.signal,
        );
      }
      if (controller.signal.aborted) return;
      setPuzzle(p);
      setBoard(fenToBoard(p.fen));
      setMoveStep(0);
      setStatus("solving");
      setHintShown(false);
      setLastMove(null);
      setBoardFlipped(false);
      setPromotionPending(null);
      setShowConfetti(false);
      setRatingChange(null);
    } catch (err) {
      if (controller.signal.aborted) return;
      const msg = err instanceof Error ? err.message : "Failed to fetch puzzle";
      setError(msg);
      addToast(msg, "error");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [addToast, clearTimers, mode]);

  useEffect(() => {
    let active = true;
    if (mode === "rush") {
      requestRef.current?.abort();
      clearTimers();
      return;
    }
    queueMicrotask(() => { if (active) void fetchPuzzle(undefined, mode); });
    return () => { active = false; requestRef.current?.abort(); clearTimers(); };
  }, [fetchPuzzle, clearTimers, mode]);

  const handleModeChange = (nextMode: PuzzleMode) => {
    if (nextMode === mode) return;
    requestRef.current?.abort();
    clearTimers();
    if (nextMode !== "rush") {
      setLoading(true);
      setError(null);
    }
    setMode(nextMode);
  };

  const recordOutcome = (solved: boolean) => {
    if (!puzzle) return;
    const delta = updatePuzzleRating(puzzle.rating, solved, puzzle.id);
    if (delta === null) return;
    setRatingChange(delta);
    if (solved) soundService.brilliant();
    else soundService.playAlert();
  };

  const handleMove = (from: [number, number], to: [number, number], promotion?: string) => {
    if (!puzzle || status !== "solving" || movePendingRef.current) return;

    const expectedMove = puzzle.solution[moveStep];
    if (!expectedMove) return;

    // Check if user move matches expected move
    const moveMatches =
      expectedMove.from[0] === from[0] &&
      expectedMove.from[1] === from[1] &&
      expectedMove.to[0] === to[0] &&
      expectedMove.to[1] === to[1];

    if (!moveMatches) {
      recordOutcome(false);
      setStatus("failed");
      addToast("Incorrect move. Try again!", "error");
      // Allow retry by not advancing moveStep
      retryTimerRef.current = setTimeout(() => { setStatus("solving"); retryTimerRef.current = null; }, 1500);
      return;
    }

    const movingPiece = board[from[0]][from[1]];
    const needsPromotion = movingPiece.toLowerCase() === "p" && (to[0] === 0 || to[0] === 7);
    if (needsPromotion && !promotion) {
      setPromotionPending({ from, to });
      return;
    }
    if (
      expectedMove.promotion &&
      promotion &&
      expectedMove.promotion.toLowerCase() !== promotion.toLowerCase()
    ) {
      recordOutcome(false);
      setStatus("failed");
      addToast("Incorrect promotion. Try again!", "error");
      retryTimerRef.current = setTimeout(() => {
        setStatus("solving");
        retryTimerRef.current = null;
      }, 1500);
      return;
    }

    const normalizedPromotion = promotion
      ? normalizePromotionPiece(movingPiece, promotion)
      : expectedMove.promotion
        ? normalizePromotionPiece(movingPiece, expectedMove.promotion)
        : undefined;
    const playedMove: PuzzleMove = {
      from,
      to,
      ...(normalizedPromotion ? { promotion: normalizedPromotion } : {}),
    };

    // Correct move: apply it to the board
    const newBoard = applyMove(board, playedMove);
    setBoard(newBoard);
    setLastMove({ from, to });
    setMoveStep(moveStep + 1);

    // Check if puzzle is complete (all solution moves executed)
    if (moveStep + 1 >= puzzle.solution.length) {
      recordOutcome(true);
      setStatus("correct");
      setShowConfetti(true);
      recordPuzzleSolved();
      addToast("Puzzle solved! 🎉", "success");
      return;
    }

    // Auto-apply opponent's reply move after 300ms
    movePendingRef.current = true;
    autoReplyTimerRef.current = setTimeout(() => {
      const opponentMove = puzzle.solution[moveStep + 1];
      if (!opponentMove) return;

      const opponentPiece = newBoard[opponentMove.from[0]]?.[opponentMove.from[1]] ?? ".";
      const opponentPromotion = opponentMove.promotion
        ? normalizePromotionPiece(opponentPiece, opponentMove.promotion)
        : undefined;
      const newBoardAfterOpponent = applyMove(newBoard, {
        ...opponentMove,
        ...(opponentPromotion ? { promotion: opponentPromotion } : {}),
      });
      setBoard(newBoardAfterOpponent);
      setLastMove({
        from: opponentMove.from,
        to: opponentMove.to,
      });
      setMoveStep(moveStep + 2);

      // Check again if puzzle is complete
      if (moveStep + 2 >= puzzle.solution.length) {
        recordOutcome(true);
        setStatus("correct");
        setShowConfetti(true);
        recordPuzzleSolved();
        addToast("Puzzle solved! 🎉", "success");
      }

      movePendingRef.current = false;
      autoReplyTimerRef.current = null;
    }, 300);
  };

  const handleShowHint = () => {
    if (!puzzle || status !== "solving" || movePendingRef.current || moveStep >= puzzle.solution.length) return;

    recordOutcome(false);
    const nextMove = puzzle.solution[moveStep];
    setHintShown(true);

    // Highlight the source square only
    hintTimerRef.current = setTimeout(() => {
      setHintShown(false);
      hintTimerRef.current = null;
    }, 3000);

    addToast(
      `Hint: Move the piece on ${String.fromCharCode(97 + nextMove.from[1])}${8 - nextMove.from[0]}`,
      "info"
    );
  };

  const handleReset = () => {
    if (!puzzle) return;
    clearTimers();
    setShowConfetti(false);
    setBoard(fenToBoard(puzzle.fen));
    setMoveStep(0);
    setStatus("solving");
    setHintShown(false);
    setLastMove(null);
    setBoardFlipped(false);
    setPromotionPending(null);
  };

  const handlePromotionSelect = (piece: string) => {
    if (!promotionPending) return;
    const pending = promotionPending;
    setPromotionPending(null);
    handleMove(pending.from, pending.to, piece);
  };

  if (mode === "rush") {
    return <PuzzleRushMode onModeChange={handleModeChange} />;
  }

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center h-dvh w-dvw bg-(--bg) gap-4">
        <Loader2 size={32} className="text-(--text-secondary) animate-spin" />
        <p className="text-sm text-(--text-secondary)">Loading puzzle…</p>
      </div>
    );
  }

  if (error || !puzzle) {
    return (
      <div className="flex flex-col items-center justify-center h-dvh w-dvw bg-(--bg) gap-6 p-4">
        <div className="text-center flex flex-col gap-2">
          <h2 className="text-xl font-bold text-red-400">Failed to load puzzle</h2>
          <p className="text-sm text-(--text-secondary)">{error || "Unknown error"}</p>
        </div>
        <button onClick={() => void fetchPuzzle(puzzle?.id, mode)} className="px-4 py-2 rounded-lg bg-(--accent-primary) text-white font-semibold">Try again</button>
        <button
          onClick={() => navigate("/")}
          className="px-4 py-2 rounded-lg bg-(--accent-primary) hover:bg-(--accent-dark) text-white font-semibold transition-colors flex items-center gap-2"
        >
          <Home size={16} />
          Back to lobby
        </button>
      </div>
    );
  }

  const sideToMove = moveStep % 2 === 0 ? puzzle.sideToMove : puzzle.sideToMove === "white" ? "black" : "white";
  const isUsersTurn = sideToMove === puzzle.sideToMove;
  const hintSquare =
    hintShown && moveStep < puzzle.solution.length ? puzzle.solution[moveStep].from : null;
  const boardOrientation: "white" | "black" =
    (puzzle.sideToMove === "black") !== boardFlipped ? "black" : "white";
  const promotionPiece = promotionPending
    ? board[promotionPending.from[0]]?.[promotionPending.from[1]] ?? "."
    : ".";
  const promotionColor: "white" | "black" =
    promotionPiece === promotionPiece.toUpperCase() ? "white" : "black";

  return (
    <div className="h-dvh w-dvw overflow-hidden flex flex-col bg-(--bg) select-none p-1 gap-1">
      <PuzzleModeSwitcher mode={mode} onChange={handleModeChange} />
      {showConfetti && <Confetti />}

      {/* Congratulatory new personal best streak banner */}
      {isNewBestStreak && (
        <div
          role="status"
          aria-live="polite"
          className="shrink-0 flex items-center justify-between px-3 py-2 rounded-xl bg-linear-to-r from-amber-500/20 via-orange-500/20 to-amber-500/20 border border-amber-500/40 text-amber-200 text-xs sm:text-sm animate-fade-in"
        >
          <div className="flex items-center gap-2">
            <Trophy size={16} className="text-amber-400 shrink-0 animate-bounce" />
            <span className="font-bold">
              🎉 New Personal Best Streak: {currentStreak} {currentStreak === 1 ? "day" : "days"}!
            </span>
          </div>
          <button
            onClick={dismissNewBestStreak}
            aria-label="Dismiss new record notification"
            className="p-1 rounded hover:bg-amber-500/20 text-amber-300 hover:text-white transition-colors"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Header: Puzzle info & Streak tracker */}
      <div className="shrink-0 flex flex-col gap-1.5 p-2 sm:px-4 sm:py-2.5 rounded-xl bg-(--bg-secondary) border border-(--border)">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Left: Title & Rating */}
          <div className="flex items-center gap-3 sm:gap-4 min-w-0">
            <div className="flex flex-col gap-0.5 min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <p className="text-[10px] sm:text-xs font-semibold uppercase tracking-widest text-(--text-tertiary)">
                  {mode === "daily" ? "Daily Tactics" : "Adaptive Tactics"}
                </p>
                {/* Streak Badge */}
                <span
                  title={`Current Streak: ${currentStreak} days | Longest: ${longestStreak} days`}
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] font-bold border transition-colors ${
                    solvedToday
                      ? "bg-orange-500/20 text-orange-400 border-orange-500/40"
                      : currentStreak > 0
                      ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
                      : "bg-(--bg-tertiary) text-(--text-secondary) border-(--border)"
                  }`}
                >
                  <Flame size={12} className={solvedToday ? "text-orange-400 fill-orange-400" : "text-amber-400"} />
                  {currentStreak} {currentStreak === 1 ? "Day" : "Days"}
                  <span className="text-[10px] opacity-75 font-normal">(Best: {longestStreak})</span>
                </span>
              </div>
              <p className="text-xs sm:text-sm font-bold text-(--text)">Puzzle: {puzzle.rating} · Your rating: {Math.round(puzzleRating)}</p>
            </div>
            <div className="hidden md:flex items-center gap-1 flex-wrap">
              {puzzle.themes.map((theme) => (
                <span
                  key={theme}
                  className="px-2 py-0.5 text-xs font-semibold bg-(--accent-primary)/20 text-(--accent-primary) rounded-full border border-(--accent-primary)/30"
                >
                  {theme}
                </span>
              ))}
            </div>
          </div>

          {/* Right: Moves & Turn */}
          <div className="ml-auto text-right flex flex-col gap-0.5 shrink-0">
            <p className="text-[10px] sm:text-xs font-semibold uppercase tracking-widest text-(--text-tertiary)">
              {puzzle.sideToMove === "white" ? "White to move" : "Black to move"}
            </p>
            <p className="text-xs sm:text-sm font-mono text-(--text-secondary)">
              {moveStep} / {puzzle.solution.length} moves
            </p>
          </div>
        </div>

        {/* Weekly Streak Calendar Row */}
        <div className="flex items-center justify-between sm:justify-start gap-1 sm:gap-2 pt-1 border-t border-(--border)/60">
          <span className="text-[10px] sm:text-xs font-semibold uppercase tracking-wider text-(--text-tertiary) shrink-0 mr-1 hidden xs:inline">
            Week:
          </span>
          <div className="flex items-center gap-1 sm:gap-1.5 flex-1 sm:flex-none justify-between sm:justify-start">
            {weeklyDays.map((d) => (
              <div
                key={d.dateStr}
                title={`${d.dateStr}: ${
                  d.isSolved
                    ? "Solved ✓"
                    : d.isToday
                    ? "Today (unsolved)"
                    : d.isFuture
                    ? "Upcoming"
                    : "Missed"
                }`}
                className={`flex flex-col items-center justify-center px-1.5 py-0.5 rounded-md text-[10px] min-w-[26px] sm:min-w-[32px] border transition-all ${
                  d.isSolved
                    ? "bg-green-500/20 text-green-300 border-green-500/40 font-bold"
                    : d.isToday
                    ? "bg-(--accent-primary)/25 text-white border-(--accent-primary) font-bold ring-1 ring-(--accent-primary)"
                    : d.isFuture
                    ? "bg-(--bg) text-(--text-tertiary) border-(--border)/40 opacity-60"
                    : "bg-(--bg) text-(--text-secondary) border-(--border)"
                }`}
              >
                <span className="text-[9px] font-medium leading-none">{d.dayName}</span>
                <span className="text-[10px] leading-tight flex items-center justify-center h-3 mt-0.5">
                  {d.isSolved ? (
                    <Check size={10} className="stroke-[3]" />
                  ) : d.isToday ? (
                    <span className="w-1.5 h-1.5 rounded-full bg-(--accent-primary) animate-pulse" />
                  ) : (
                    <span className="text-[9px] text-(--text-tertiary)">•</span>
                  )}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {ratingChange !== null && (
        <div role="status" aria-live="polite" className={`shrink-0 rounded-lg px-3 py-2 text-sm font-semibold tabular-nums motion-safe:animate-[rating-feedback_450ms_ease-out] ${ratingChange >= 0 ? "bg-green-500/15 text-green-800 [.dark_&]:text-green-300" : "bg-(--bg-secondary) text-(--text)"}`}>
          {ratingChange >= 0 ? "+" : ""}{ratingChange} Rating · {Math.round(puzzleRating)}
        </div>
      )}

      {/* Board */}
      <PuzzleBoard
        board={board}
        onMove={handleMove}
        highlightedSquare={hintSquare}
        lastMove={lastMove}
        orientation={boardOrientation}
        interactive={status === "solving" && !promotionPending}
      />

      {promotionPending && (
        <PromotionModal
          color={promotionColor}
          onSelect={handlePromotionSelect}
          onCancel={() => setPromotionPending(null)}
        />
      )}

      {/* Footer: Actions */}
      <div className="shrink-0 flex items-center justify-between px-3 h-10 rounded-xl bg-(--bg-secondary) border border-(--border) gap-2">
        <div className="flex items-center gap-1">
          <button
            onClick={handleReset}
            title="Reset puzzle to starting position"
            className="p-1.5 rounded-lg text-(--text-tertiary) hover:text-(--text) hover:bg-(--bg-tertiary) transition-colors"
          >
            <RotateCcw size={13} />
          </button>
          <button
            onClick={() => setBoardFlipped((flipped) => !flipped)}
            title="Flip board"
            aria-label="Flip board orientation"
            aria-pressed={boardFlipped}
            className="p-1.5 rounded-lg text-(--text-tertiary) hover:text-(--text) hover:bg-(--bg-tertiary) transition-colors"
          >
            <RefreshCw size={13} />
          </button>
          <span className="w-px h-4 bg-(--border) mx-0.5" />
          <button
            onClick={handleShowHint}
            disabled={hintShown || status !== "solving"}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-(--accent-dark) hover:bg-(--accent-primary) text-white rounded-lg text-xs font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Lightbulb size={12} />
            Hint
          </button>
        </div>

        {status === "correct" && (
          <div className="flex items-center gap-2">
            <span className="text-green-400 font-bold text-sm">✓ Puzzle solved!</span>
            <button
              onClick={() => void fetchPuzzle(puzzle.id)}
              className="px-3 py-1.5 bg-(--accent-primary) hover:bg-(--accent-dark) text-white rounded-lg text-xs font-semibold transition-colors"
            >
              Next puzzle
            </button>
          </div>
        )}

        {status !== "correct" && (
          <button className="text-xs font-semibold px-2 py-1 rounded hover:bg-(--bg-tertiary)" onClick={() => { recordOutcome(false); void fetchPuzzle(puzzle.id); }}>Next puzzle</button>
        )}
        {status === "failed" && <span className="text-red-400 font-semibold text-xs">Try again</span>}

        {status === "solving" && (
          <span className="text-xs text-(--text-tertiary) italic">
            {isUsersTurn ? "Your turn" : "Opponent's turn"}
          </span>
        )}
      </div>
    </div>
  );
}
