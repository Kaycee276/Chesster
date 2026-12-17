import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, Upload, Hash, X, Loader2, Gauge, FileUp, RotateCw, LayoutGrid } from "lucide-react";
import MoveNavigator from "../components/MoveNavigator";
import EvaluationGraph from "../components/EvaluationGraph";
import PromotionModal from "../components/PromotionModal";
import BoardEditor from "../components/BoardEditor";
import VariationMoveList from "../components/VariationMoveList";
import MoveBadge from "../components/analysis/MoveBadge";
import { useToastStore } from "../store/toastStore";
import { api } from "../api/gameApi";
import type { MoveRecord } from "../types/game";
import { useMoveAccuracyAnalysis } from "../hooks/useMoveAccuracyAnalysis";
import {
  formatAccuracy,
  MOVE_QUALITY_META,
  type AccuracySummary,
  type MoveQuality,
} from "../utils/moveAccuracy";
import {
  calculateGameAccuracy,
  estimatePerformanceRating,
} from "../utils/capsCalculator";
import {
  INITIAL_BOARD,
  getPossibleMoves,
  squareToAlgebraic,
  parseFen,
} from "../utils/chessUtils";
import { splitPgnGames, PgnParseError, type ReplayedMove } from "../utils/pgnParser";
import EvaluationBar from "../components/EvaluationBar";
import AnalysisControlBar from "../components/AnalysisControlBar";
import {
  loadAnalysisPreferences,
  saveAnalysisPreferences,
  type AnalysisPreferences,
} from "../utils/analysisPreferences";
import {
  formatEvaluation,
  getBestMoveForDisplay,
  type EngineEvaluation,
} from "../utils/engineEvaluation";
import { useStockfishEvaluation } from "../hooks/useStockfishEvaluation";
import {
  addMove,
  createRootNode,
  createTreeFromReplayedMoves,
  deleteVariation,
  findChildByUci,
  findNode,
  getAncestors,
  getMainline,
  getSiblingInfo,
  parsePgnToTree,
  promoteVariation,
  serializeTreeToPgn,
  toReplayedMoves,
  updateComment,
  ROOT_NODE_ID,
  type VariationTree,
} from "../utils/variationTree";

const PIECE_SYMBOLS: Record<string, string> = {
  K: "♔",
  Q: "♕",
  R: "♖",
  B: "♗",
  N: "♘",
  P: "♙",
  k: "♚",
  q: "♛",
  r: "♜",
  b: "♝",
  n: "♞",
  p: "♟",
};

/** A game extracted from a dropped PGN file, replayed lazily on selection. */
interface PgnFileGame {
  headers: Record<string, string>;
  pgn: string;
}

/** Builds the dropdown label for an extracted PGN game. */
function gameLabel(game: PgnFileGame, index: number): string {
  const white = game.headers.White;
  const black = game.headers.Black;
  if (white && black) return `${index + 1}. ${white} vs ${black}`;
  const event = game.headers.Event;
  if (event) return `${index + 1}. ${event}`;
  return `Game ${index + 1}`;
}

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

/** Turns a raw MoveRecord (from a live/finished match) into a ReplayedMove
 * the analysis board understands. Match records don't carry SAN text, so a
 * simple coordinate label is used for display instead. */
function moveRecordToReplayed(m: MoveRecord, index: number): ReplayedMove {
  return {
    moveNumber: Math.floor(index / 2) + 1,
    color: m.player,
    san: `${squareToAlgebraic(m.from_position)}${m.piece.toLowerCase() === "p" ? "" : m.piece.toUpperCase()}-${squareToAlgebraic(m.to_position)}`,
    from: m.from_position,
    to: m.to_position,
    piece: m.piece,
    isCapture: false,
    isCheck: !!m.is_check,
    isCheckmate: !!m.is_checkmate,
    boardAfter: m.board_state_after,
  };
}

interface AnalysisPageProps {
  initialFen?: string | null;
  initialGameCode?: string | null;
}

export default function AnalysisPage({ initialFen = null, initialGameCode = null }: AnalysisPageProps = {}) {
  const navigate = useNavigate();
  const { addToast } = useToastStore();

  const [tree, setTree] = useState<VariationTree>(() => createRootNode());
  const [activeNodeId, setActiveNodeId] = useState(ROOT_NODE_ID);
  const [headers, setHeaders] = useState<Record<string, string>>({});
  const [moves, setMoves] = useState<ReplayedMove[]>([]);
  const [headers, setHeaders] = useState<Record<string, string>>((): Record<string, string> =>
    initialFen ? { Event: "Puzzle review" } : {}
  );
  const [result, setResult] = useState("*");
  const [isPlaying, setIsPlaying] = useState(false);
  const [selectedSquare, setSelectedSquare] = useState<[number, number] | null>(null);
  const [promotionPending, setPromotionPending] = useState<{
    from: [number, number];
    to: [number, number];
  } | null>(null);

  const [showPgnModal, setShowPgnModal] = useState(false);
  const [showBoardEditor, setShowBoardEditor] = useState(false);
  // Custom position loaded from the board editor (#757). When set, it
  // replaces the standard starting board; imported games clear it.
  const [customStart, setCustomStart] = useState<{
    board: string[][];
    turn: "white" | "black";
    fen: string;
  } | null>(() => {
    if (!initialFen) return null;
    try {
      const parsed = parseFen(initialFen);
      return { board: parsed.board, turn: parsed.turn, fen: initialFen };
    } catch {
      return null;
    }
  });
  const [pgnInput, setPgnInput] = useState("");
  const [matchIdInput, setMatchIdInput] = useState(initialGameCode ?? "");
  const [loadingMatch, setLoadingMatch] = useState(false);

  // ── PGN drag-and-drop upload (#318) ──────────────────────────────
  // Dropping a .pgn file on the window loads it directly; collections with
  // several games show a selector so one game can be chosen for analysis.
  const [isDragOver, setIsDragOver] = useState(false);
  const [fileGames, setFileGames] = useState<PgnFileGame[]>([]);
  const [selectedFileGame, setSelectedFileGame] = useState(0);
  const [loadingFile, setLoadingFile] = useState(false);
  const dragDepth = useRef(0);

  const activeNode = useMemo(
    () => findNode(tree, activeNodeId) ?? tree,
    [tree, activeNodeId],
  );
  const mainlineNodes = useMemo(() => getMainline(tree), [tree]);
  const moves = useMemo(() => toReplayedMoves(tree), [tree]);
  const currentBoard = useMemo(() => {
    try {
      return parseFen(activeNode.fen).board;
    } catch {
      return INITIAL_BOARD;
    }
  }, [activeNode.fen]);
  const turnToMove: "white" | "black" =
    activeNode.fen.trim().split(/\s+/)[1] === "b" ? "black" : "white";
  const currentIndex = useMemo(() => {
    const index = mainlineNodes.findIndex((node) => node.id === activeNode.id);
    if (index >= 0) return index;
    if (activeNode.id === tree.id) return -1;
    return Math.max(-1, Math.min(mainlineNodes.length - 1, activeNode.ply - 2));
  }, [activeNode, mainlineNodes, tree.id]);

  // ── Move accuracy analysis (#313) ────────────────────────────────────────
  // Evaluates every mainline position with Stockfish and classifies each
  // move by centipawn loss. Branch moves are excluded: they are exploratory.
  const accuracy = useMoveAccuracyAnalysis(moves);
  const classifiedMoves = accuracy.result?.moves;

  const classificationFor = (moveIndex: number) => classifiedMoves?.[moveIndex];

  const qualityBadge = (moveIndex: number) => {
    const classification = classificationFor(moveIndex);
    if (!classification) return null;

    // For the tooltip, we need the evaluations before and after this move.
    // We use a simple heuristic: if the live evaluation matches the position
    // after this move, we can extract the before-eval from the move history.
    // Otherwise, we'll get partial data when variations are available.
    const evalBefore: number | null = null;
    let evalAfter: number | null = null;
    let bestLine: string | null = null;

    // Try to get evaluation data from variations if the current move is the
    // one being displayed. This is the best we can do without storing full
    // evaluation history (that's a future optimization).
    if (variations && variations.length > 0) {
      // The first variation is the main line analysis for the current position
      const mainVar = variations[0];
      if (mainVar && mainVar.scoreCp !== undefined) {
        evalAfter = mainVar.scoreCp;
        bestLine = getBestMoveForDisplay(mainVar);
      }
    }

    return (
      <MoveBadge
        quality={classification.quality}
        cpl={Math.round(classification.cpl)}
        evalBefore={evalBefore}
        evalAfter={evalAfter}
        bestLine={bestLine}
        isBest={classification.quality === "best"}
      />
    );
  };

  const QUALITY_ORDER: MoveQuality[] = ["brilliant", "best", "good", "inaccuracy", "mistake", "blunder"];

  const accuracyRow = (label: string, summary: AccuracySummary) => {
    if (summary.total === 0) return null;
    return (
      <div className="flex-1 min-w-0 flex flex-col gap-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-(--text-tertiary)">
            {label}
          </span>
          <span className="text-base font-bold font-mono">{formatAccuracy(summary.accuracy)}%</span>
        </div>
        <div
          className="h-1.5 rounded-full bg-(--bg) overflow-hidden"
          role="meter"
          aria-label={`${label} accuracy`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(summary.accuracy)}
        >
          <div
            className={`h-full rounded-full ${summary.accuracy >= 80 ? "acc-meter-strong" : "acc-meter-weak"}`}
            style={{ width: `${summary.accuracy}%` }}
          />
        </div>
        <div className="flex flex-wrap gap-x-2 gap-y-0.5">
          {QUALITY_ORDER.map((q) =>
            summary.counts[q] > 0 ? (
              <span key={q} className="text-[10px] text-(--text-tertiary)">
                <span className={`acc-badge ${MOVE_QUALITY_META[q].className}`}>
                  {MOVE_QUALITY_META[q].glyph}
                </span>{" "}
                {summary.counts[q]}
              </span>
            ) : null
          )}
        </div>
      </div>
    );
  };

  const selectNode = useCallback((nodeId: string) => {
    setIsPlaying(false);
    setSelectedSquare(null);
    setActiveNodeId(nodeId);
  }, []);

  const goToMove = useCallback(
    (index: number) => {
      const clamped = Math.max(-1, Math.min(mainlineNodes.length - 1, index));
      const target = clamped < 0 ? tree : mainlineNodes[clamped];
      if (target) selectNode(target.id);
    },
    [mainlineNodes, selectNode, tree],
  );

  // ── Tree keyboard navigation (#847) ───────────────────────────────────────
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable ||
          target.getAttribute?.("contenteditable") === "true" ||
          (typeof target.closest === "function" && Boolean(target.closest('[contenteditable="true"]'))))
      ) {
        return;
      }

      const activate = (nodeId: string) => {
        e.preventDefault();
        setIsPlaying(false);
        setSelectedSquare(null);
        setActiveNodeId(nodeId);
      };

      if (e.key === "ArrowLeft") {
        if (activeNode.parentId) {
          const parent = findNode(tree, activeNode.parentId);
          if (parent) activate(parent.id);
        }
        return;
      }

      if (e.key === "ArrowRight") {
        const next = activeNode.children[0];
        if (next) activate(next.id);
        return;
      }

      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        const { parent, siblings, index } = getSiblingInfo(tree, activeNode.id);
        if (parent && siblings.length > 1 && index >= 0) {
          const delta = e.key === "ArrowUp" ? -1 : 1;
          const nextIndex = (index + delta + siblings.length) % siblings.length;
          activate(siblings[nextIndex].id);
        }
        return;
      }

      if (e.key === "Home") {
        activate(tree.id);
      } else if (e.key === "End") {
        const last = mainlineNodes[mainlineNodes.length - 1];
        if (last) activate(last.id);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeNode, mainlineNodes, tree]);

  // ── Engine Evaluation & Analysis Settings (#438) ─────────────────────────
  const [analysisPrefs, setAnalysisPrefs] = useState<AnalysisPreferences>(() =>
    loadAnalysisPreferences()
  );

  const currentFen = activeNode.fen;

  const currentPgn = useMemo(() => {
    if (mainlineNodes.length === 0) return "";
    return serializeTreeToPgn(tree, { headers, result });
  }, [tree, headers, result, mainlineNodes.length]);

  const { evaluation: liveEvaluation, variations } = useStockfishEvaluation(currentFen, {
    depth: analysisPrefs.targetDepth,
    multiPv: analysisPrefs.multiPv,
    threads: analysisPrefs.threads,
    hashSizeMb: analysisPrefs.hashSizeMb,
    enabled: !analysisPrefs.isPaused,
  });

  const handleDepthChange = (depth: number) => {
    setAnalysisPrefs((prev) => {
      const next = { ...prev, targetDepth: depth, maxDepth: depth };
      saveAnalysisPreferences(next);
      return next;
    });
  };

  const handleThreadsChange = (threads: number) => {
    setAnalysisPrefs((prev) => {
      const next = { ...prev, threads };
      saveAnalysisPreferences(next);
      return next;
    });
  };

  const handleHashSizeChange = (hashSizeMb: number) => {
    setAnalysisPrefs((prev) => {
      const next = { ...prev, hashSizeMb };
      saveAnalysisPreferences(next);
      return next;
    });
  };

  const handleMultiPvChange = (lines: number) => {
    setAnalysisPrefs((prev) => {
      const next = { ...prev, multiPv: lines };
      saveAnalysisPreferences(next);
      return next;
    });
  };

  const handleTogglePause = () => {
    setAnalysisPrefs((prev) => {
      const next = { ...prev, isPaused: !prev.isPaused };
      saveAnalysisPreferences(next);
      return next;
    });
  };

  const handleToggleLockWhiteBottom = () => {
    setAnalysisPrefs((prev) => {
      const next = { ...prev, lockWhiteBottom: !prev.lockWhiteBottom };
      saveAnalysisPreferences(next);
      return next;
    });
  };

  const formattedVariations = variations
    .filter((v): v is EngineEvaluation => Boolean(v && v.pv && v.pv.length > 0))
    .map((v) => ({
      multipv: v.multipv ?? 1,
      scoreText: formatEvaluation(v.scoreCp, v.mate),
      pv: v.pv ?? [],
    }));

  const isPlayerPieceOf = (piece: string, color: "white" | "black") =>
    piece !== "." &&
    (color === "white" ? piece === piece.toUpperCase() : piece === piece.toLowerCase());

  // ── Branch exploration: play any legal candidate move from here (#251) ────
  const commitBranchMove = (from: [number, number], to: [number, number], promotion?: string) => {
    const uci = `${squareToAlgebraic(from)}${squareToAlgebraic(to)}${promotion?.toLowerCase() ?? ""}`;
    const existing = findChildByUci(activeNode, uci);
    if (existing) {
      selectNode(existing.id);
      return;
    }

    try {
      const nextTree = addMove(tree, activeNode.id, { from, to, promotion });
      const updatedParent = findNode(nextTree, activeNode.id) ?? nextTree;
      const added = findChildByUci(updatedParent, uci);
      setTree(nextTree);
      if (added) selectNode(added.id);
      else setSelectedSquare(null);
    } catch {
      setSelectedSquare(null);
    }
  };

  const handlePromote = (piece: string) => {
    if (!promotionPending) return;
    commitBranchMove(promotionPending.from, promotionPending.to, piece);
    setPromotionPending(null);
  };

  const handleSquareClick = (row: number, col: number) => {
    if (promotionPending) return;
    const piece = currentBoard[row][col];

    if (!selectedSquare) {
      if (piece === "." || !isPlayerPieceOf(piece, turnToMove)) return;
      setSelectedSquare([row, col]);
      return;
    }

    if (selectedSquare[0] === row && selectedSquare[1] === col) {
      setSelectedSquare(null);
      return;
    }

    if (isPlayerPieceOf(piece, turnToMove)) {
      setSelectedSquare([row, col]);
      return;
    }

    const legalMoves = getPossibleMoves(currentBoard, selectedSquare, turnToMove);
    if (!legalMoves.some(([r, c]) => r === row && c === col)) {
      setSelectedSquare(null);
      return;
    }

    const movingPiece = currentBoard[selectedSquare[0]][selectedSquare[1]];
    const isPromotion = movingPiece.toLowerCase() === "p" && (row === 0 || row === 7);
    if (isPromotion) {
      setPromotionPending({ from: selectedSquare, to: [row, col] });
      return;
    }

    commitBranchMove(selectedSquare, [row, col]);
  };

  // ── Custom position from the board editor (#757) ────────────────────────
  const handleApplyPosition = (fen: string) => {
    try {
      const parsed = parseFen(fen);
      setCustomStart({ board: parsed.board, turn: parsed.turn, fen });
      setTree(createRootNode(fen, { Event: "Custom position" }, "*"));
      setHeaders({ Event: "Custom position" });
      setResult("*");
      setActiveNodeId(ROOT_NODE_ID);
      setSelectedSquare(null);
      setShowBoardEditor(false);
      addToast("Custom position loaded", "success");
    } catch (err) {
      addToast(err instanceof Error ? err.message : "Invalid position", "error");
    }
  };

  // ── PGN import ──────────────────────────────────────────────────────────
  const handleImportPgn = () => {
    try {
      const parsed = parsePgnToTree(pgnInput);
      const moveCount = getMainline(parsed).length;
      setTree(parsed);
      setHeaders(parsed.headers);
      setResult(parsed.result);
      setActiveNodeId(ROOT_NODE_ID);
      setSelectedSquare(null);
      setCustomStart(null);
      setShowPgnModal(false);
      setPgnInput("");
      addToast(`Imported ${moveCount} moves`, "success");
    } catch (err) {
      addToast(err instanceof PgnParseError ? err.message : "Failed to parse PGN", "error");
    }
  };

  // Applies a game extracted from a dropped file: replays its moves into
  // the analysis tree. Shared by the instant single-game load and the
  // multi-game selector so both paths behave identically. The selector is
  // kept visible when the file holds several games so the player can
  // switch between them.
  const applyFileGame = useCallback(
    (game: PgnFileGame, keepSelector = false) => {
      try {
        const parsed = parsePgnToTree(game.pgn);
        const moveCount = getMainline(parsed).length;
        setTree(parsed);
        setHeaders(parsed.headers);
        setResult(parsed.result);
        setActiveNodeId(ROOT_NODE_ID);
        setSelectedSquare(null);
        setCustomStart(null);
        if (!keepSelector) setFileGames([]);
        addToast(`Imported ${moveCount} moves`, "success");
      } catch (err) {
        addToast(err instanceof PgnParseError ? err.message : "Failed to parse PGN file", "error");
      }
    },
    [addToast]
  );

  const handleFileGameSelect = (index: number) => {
    setSelectedFileGame(index);
    const game = fileGames[index];
    if (game) applyFileGame(game, true);
  };

  const readFileAsGames = useCallback(
    (file: File) => {
      setLoadingFile(true);
      const reader = new FileReader();
      reader.onerror = () => {
        setLoadingFile(false);
        addToast(`Could not read ${file.name}`, "error");
      };
      reader.onload = () => {
        setLoadingFile(false);
        const text = typeof reader.result === "string" ? reader.result : "";
        if (!text.trim()) {
          addToast(`${file.name} is empty`, "error");
          return;
        }
        const games = splitPgnGames(text);
        if (games.length === 0) {
          addToast(`${file.name} contains no games`, "error");
          return;
        }
        if (games.length === 1) {
          applyFileGame(games[0]);
          return;
        }
        // Collection: show the selector and load the first game right
        // away. A corrupt game surfaces the parse error on selection.
        setFileGames(games);
        setSelectedFileGame(0);
        addToast(`${games.length} games found — pick one to analyze`, "success");
        applyFileGame(games[0], true);
      };
      reader.readAsText(file);
    },
    [addToast, applyFileGame]
  );

  // Dragover must be cancelled on the window so the browser does not
  // navigate away to open the file; the counter tracks nested targets so
  // crossing child elements never flickers the highlight off.
  useEffect(() => {
    const hasPgnFile = (e: DragEvent) =>
      Array.from(e.dataTransfer?.files ?? []).some(
        (f) => f.name.toLowerCase().endsWith(".pgn") || f.type.startsWith("text/") || f.type === ""
      );

    const onDragOver = (e: DragEvent) => {
      if (!hasPgnFile(e)) return;
      e.preventDefault();
    };
    const onDragEnter = (e: DragEvent) => {
      if (!hasPgnFile(e)) return;
      e.preventDefault();
      dragDepth.current += 1;
      setIsDragOver(true);
    };
    const onDragLeave = (e: DragEvent) => {
      if (!hasPgnFile(e)) return;
      e.preventDefault();
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setIsDragOver(false);
    };
    const onDrop = (e: DragEvent) => {
      if (!hasPgnFile(e)) return;
      e.preventDefault();
      dragDepth.current = 0;
      setIsDragOver(false);
      const file = Array.from(e.dataTransfer?.files ?? []).find(
        (f) => f.name.toLowerCase().endsWith(".pgn") || f.type.startsWith("text/") || f.type === ""
      );
      if (file) readFileAsGames(file);
    };

    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [readFileAsGames]);

  // ── Match ID loader ─────────────────────────────────────────────────────
  const loadMatchByCode = useCallback(async (rawCode: string) => {
    const code = rawCode.trim();
    if (!code) return;
    setLoadingMatch(true);
    try {
      const data = await api.getMoves(code);
      const records: MoveRecord[] = Array.isArray(data.data) ? data.data : [];
      if (!data.success || records.length === 0) {
        addToast("No moves found for that match ID", "error");
        return;
      }
      const matchTree = createTreeFromReplayedMoves(records.map(moveRecordToReplayed), {
        headers: { Event: `Match ${code}` },
        result: "*",
      });
      setTree(matchTree);
      setHeaders({ Event: `Match ${code}` });
      setResult("*");
      setActiveNodeId(ROOT_NODE_ID);
      setSelectedSquare(null);
      setCustomStart(null);
      setMatchIdInput(code);
      addToast(`Loaded ${records.length} moves from match ${code}`, "success");
    } catch {
      addToast("Failed to load that match", "error");
    } finally {
      setLoadingMatch(false);
    }
  }, [addToast]);

  useEffect(() => {
    if (!initialGameCode) return;
    let active = true;
    queueMicrotask(() => {
      if (active) void loadMatchByCode(initialGameCode);
    });
    return () => {
      active = false;
    };
  }, [initialGameCode, loadMatchByCode]);

  const mainlineIndexByNodeId = useMemo(
    () => new Map(mainlineNodes.map((node, index) => [node.id, index])),
    [mainlineNodes],
  );

  const handlePromoteVariation = useCallback((nodeId: string) => {
    setTree((previous) => promoteVariation(previous, nodeId));
  }, []);

  const handleDeleteVariation = useCallback(
    (nodeId: string) => {
      const node = findNode(tree, nodeId);
      if (!node?.parentId) return;
      const activeIsInside = getAncestors(tree, activeNodeId).some((ancestor) => ancestor.id === nodeId);
      setTree((previous) => deleteVariation(previous, nodeId));
      if (activeNodeId === nodeId || activeIsInside) {
        setActiveNodeId(node.parentId);
      }
    },
    [tree, activeNodeId],
  );

  const handleComment = useCallback((nodeId: string, comment: string) => {
    setTree((previous) => updateComment(previous, nodeId, comment));
  }, []);

  const [isFlipped, setIsFlipped] = useState(false);
  const activeOrientation: "white" | "black" = analysisPrefs.lockWhiteBottom
    ? "white"
    : isFlipped
      ? "black"
      : "white";

  const capsAccuracy = useMemo(() => {
    if (!accuracy.evaluations || accuracy.evaluations.length <= 1) return null;
    return calculateGameAccuracy(accuracy.evaluations);
  }, [accuracy.evaluations]);

  return (
    <div className="h-dvh w-dvw overflow-hidden flex flex-col bg-(--bg) p-2 gap-2">
      {promotionPending && <PromotionModal color={turnToMove} onSelect={handlePromote} />}

      {/* ── PGN drag-and-drop overlay (#318) ── */}
      {isDragOver && (
        <div
          className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-2 bg-black/60 border-4 border-dashed border-(--accent-primary) pointer-events-none"
          role="status"
        >
          <FileUp size={40} className="text-(--accent-primary)" aria-hidden="true" />
          <p className="text-lg font-bold">Drop PGN to analyze</p>
          <p className="text-xs text-(--text-secondary)">
            Single games load instantly · collections offer a selector
          </p>
        </div>
      )}

      {showBoardEditor && (
        <BoardEditor
          initialFen={customStart?.fen}
          onApply={handleApplyPosition}
          onClose={() => setShowBoardEditor(false)}
        />
      )}

      {showPgnModal && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
          <div className="bg-(--bg) border border-(--border) rounded-2xl p-4 w-full max-w-lg flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-sm uppercase tracking-wide">Import PGN</h3>
              <button
                onClick={() => setShowPgnModal(false)}
                className="text-(--text-tertiary) hover:text-(--text)"
              >
                <X size={18} />
              </button>
            </div>
            <textarea
              value={pgnInput}
              onChange={(e) => setPgnInput(e.target.value)}
              placeholder={"1. e4 e5 2. Nf3 Nc6 3. Bb5 ..."}
              rows={8}
              className="w-full bg-(--bg-secondary) border border-(--border) rounded-lg p-2 text-xs font-mono resize-none focus:outline-none focus:border-(--accent-primary)/60"
            />
            <button
              onClick={handleImportPgn}
              disabled={!pgnInput.trim()}
              className="w-full py-2 rounded-lg bg-(--accent-dark) hover:bg-(--accent-primary) disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm font-bold transition-colors"
            >
              Import
            </button>
          </div>
        </div>
      )}

      {/* ── Header bar ── */}
      <div className="shrink-0 flex items-center justify-between gap-1.5 sm:gap-2 px-2.5 sm:px-3 h-11 rounded-xl bg-(--bg-secondary) border border-(--border)">
        <button
          onClick={() => navigate("/")}
          className="flex items-center gap-1 sm:gap-1.5 text-xs sm:text-sm text-(--text-secondary) hover:text-(--text) transition-colors shrink-0"
        >
          <ArrowLeft size={14} /> <span className="hidden xs:inline">Lobby</span>
        </button>
        <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
          {headers.White && headers.Black && (
            <span className="text-xs text-(--text-tertiary) truncate hidden md:inline">
              {headers.White} vs {headers.Black}
              {result !== "*" ? ` · ${result}` : ""}
            </span>
          )}
          <button
            onClick={() => setShowBoardEditor(true)}
            title="Set up a custom position"
            className="flex items-center gap-1 sm:gap-1.5 px-2 sm:px-2.5 py-1.5 rounded-lg bg-(--bg) border border-(--border) hover:border-(--accent-primary)/60 text-xs font-semibold transition-colors shrink-0"
          >
            <LayoutGrid size={13} /> <span className="hidden sm:inline">Board Editor</span>
          </button>
          <button
            onClick={() => setShowPgnModal(true)}
            title="Paste PGN"
            className="flex items-center gap-1 sm:gap-1.5 px-2 sm:px-2.5 py-1.5 rounded-lg bg-(--bg) border border-(--border) hover:border-(--accent-primary)/60 text-xs font-semibold transition-colors shrink-0"
          >
            <Upload size={13} /> <span className="hidden sm:inline">Paste PGN</span>
          </button>
          <button
            type="button"
            onClick={() => setIsFlipped((f) => !f)}
            title="Flip board orientation"
            aria-label="Flip board orientation"
            className="flex items-center gap-1 sm:gap-1.5 px-2 sm:px-2.5 py-1.5 rounded-lg bg-(--bg) border border-(--border) hover:border-(--accent-primary)/60 text-xs font-semibold transition-colors shrink-0"
          >
            <RotateCw size={13} /> <span className="hidden sm:inline">Flip</span>
          </button>
          <label className="hidden md:flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-(--bg) border border-(--border) hover:border-(--accent-primary)/60 text-xs font-semibold transition-colors cursor-pointer shrink-0">
            <FileUp size={13} aria-hidden="true" /> Drop/browse PGN
            <input
              type="file"
              accept=".pgn,text/plain"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) readFileAsGames(file);
                e.target.value = "";
              }}
            />
          </label>
          <div className="flex items-center gap-1 shrink-0">
            <Hash size={12} className="text-(--text-tertiary) shrink-0" />
            <input
              value={matchIdInput}
              onChange={(e) => setMatchIdInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void loadMatchByCode(matchIdInput)}
              placeholder="Match"
              className="w-16 xs:w-20 sm:w-24 bg-(--bg) border border-(--border) rounded-lg px-2 py-1.5 text-xs focus:outline-none focus:border-(--accent-primary)/60"
            />
            <button
              onClick={() => void loadMatchByCode(matchIdInput)}
              disabled={loadingMatch || !matchIdInput.trim()}
              className="px-2 sm:px-2.5 py-1.5 rounded-lg bg-(--bg) border border-(--border) hover:border-(--accent-primary)/60 disabled:opacity-40 text-xs font-semibold transition-colors"
            >
              {loadingMatch ? <Loader2 size={13} className="animate-spin" /> : "Load"}
            </button>
          </div>
        </div>
      </div>

      {/* ── Board + move list ── */}
      <div className="flex-1 min-h-0 flex flex-col md:flex-row gap-2">
        <div className="flex-1 min-h-0 flex items-center justify-center overflow-hidden gap-2">
          {liveEvaluation && !analysisPrefs.isPaused && (
            <EvaluationBar
              scoreCp={liveEvaluation.scoreCp}
              mate={liveEvaluation.mate}
              orientation={activeOrientation}
              depth={liveEvaluation.depth}
              loading={!liveEvaluation}
            />
          )}
          <div className="w-full max-w-[min(90vw,70vh)] aspect-square">
            <div
              className="w-full h-full rounded-sm overflow-hidden shadow-2xl"
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(8, 1fr)",
                gridTemplateRows: "repeat(8, 1fr)",
              }}
            >
              {currentBoard.map((rowArr, rowIndex) =>
                rowArr.map((piece, colIndex) => {
                  const row = isFlipped ? 7 - rowIndex : rowIndex;
                  const col = isFlipped ? 7 - colIndex : colIndex;
                  const isLight = (row + col) % 2 === 0;
                  const selected =
                    selectedSquare && selectedSquare[0] === row && selectedSquare[1] === col;
                  const possible = selectedSquare
                    ? getPossibleMoves(currentBoard, selectedSquare, turnToMove).some(
                        ([r, c]) => r === row && c === col
                      )
                    : false;
                  const isCaptureTarget = possible && piece !== ".";
                  return (
                    <div
                      key={`${row}-${col}`}
                      data-testid={`analysis-square-${squareToAlgebraic([row, col])}`}
                      onClick={() => handleSquareClick(row, col)}
                      className={`relative flex items-center justify-center cursor-pointer transition-[filter] hover:brightness-110 ${
                        isLight ? "bg-(--sq-light)" : "bg-(--sq-dark)"
                      } ${selected ? "square-selected bg-yellow-400/75" : ""}`}
                    >
                      {possible && !isCaptureTarget && (
                        <div className="legal-move-dot absolute rounded-full bg-black/30 dark:bg-white/25 pointer-events-none w-[28%] h-[28%]" />
                      )}
                      {isCaptureTarget && (
                        <div className="legal-move-ring absolute rounded-full border-[3px] border-yellow-400/90 pointer-events-none w-[70%] h-[70%]" />
                      )}
                      {piece !== "." && (
                        <span
                          className={`leading-none pointer-events-none text-[7vw] sm:text-4xl ${
                            piece === piece.toUpperCase()
                              ? "board-piece-white"
                              : "board-piece-black"
                          }`}
                          style={
                            piece === piece.toUpperCase() ? WHITE_PIECE_STYLE : BLACK_PIECE_STYLE
                          }
                        >
                          {PIECE_SYMBOLS[piece]}
                        </span>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>

        <div className="md:w-72 shrink-0 flex flex-col gap-2 min-h-0">
          {/* ── Multi-game selector (#318) ── */}
          {fileGames.length > 0 && (
            <div className="shrink-0 rounded-xl bg-(--bg-secondary) border border-(--accent-primary)/40 p-2 flex items-center gap-2">
              <FileUp size={11} className="text-(--accent-primary) shrink-0" aria-hidden="true" />
              <select
                aria-label="Select game from PGN file"
                value={selectedFileGame}
                onChange={(e) => handleFileGameSelect(Number(e.target.value))}
                className="flex-1 min-w-0 bg-(--bg) border border-(--border) rounded-lg px-2 py-1.5 text-xs focus:outline-none focus:border-(--accent-primary)/60"
              >
                {fileGames.map((game, i) => (
                  <option key={`${game.pgn.slice(0, 32)}-${i}`} value={i}>
                    {gameLabel(game, i)}
                  </option>
                ))}
              </select>
              {loadingFile && (
                <Loader2 size={13} className="animate-spin text-(--text-tertiary) shrink-0" />
              )}
            </div>
          )}

          {/* Analysis Settings & Depth Gauge (#438) */}
          <AnalysisControlBar
            currentDepth={liveEvaluation?.depth ?? 0}
            targetDepth={analysisPrefs.targetDepth}
            nps={liveEvaluation?.nps ?? liveEvaluation?.metrics?.nps ?? 0}
            multiPv={analysisPrefs.multiPv}
            isPaused={analysisPrefs.isPaused}
            threads={analysisPrefs.threads}
            hashSizeMb={analysisPrefs.hashSizeMb}
            variations={formattedVariations}
            lockWhiteBottom={Boolean(analysisPrefs.lockWhiteBottom)}
            onDepthChange={handleDepthChange}
            onMultiPvChange={handleMultiPvChange}
            onThreadsChange={handleThreadsChange}
            onHashSizeChange={handleHashSizeChange}
            onTogglePause={handleTogglePause}
            onToggleLockWhiteBottom={handleToggleLockWhiteBottom}
          />

          <MoveNavigator
            currentMoveIndex={currentIndex}
            totalMoves={moves.length}
            isPlaying={isPlaying}
            onMoveChange={goToMove}
            onTogglePlay={() => setIsPlaying((p) => !p)}
            currentFen={currentFen}
            pgn={currentPgn}
            enableKeyboard={false}
          />

          {moves.length > 0 && (
            <EvaluationGraph
              evaluations={accuracy.evaluations}
              currentMoveIndex={currentIndex}
              onMoveChange={goToMove}
              moves={moves}
            />
          )}

          {/* Accuracy summary (#313) */}
          {moves.length > 0 && (
            <div className="shrink-0 rounded-xl bg-(--bg-secondary) border border-(--border) p-2.5 flex flex-col gap-2">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-(--accent-primary)">
                <Gauge size={11} /> Accuracy
                {accuracy.progress === "running" && (
                  <span
                    className="ml-auto font-mono normal-case text-(--text-tertiary)"
                    aria-live="polite"
                  >
                    {accuracy.evaluated}/{accuracy.total}
                  </span>
                )}
              </div>
              {accuracy.result ? (
                <div className="flex gap-4">
                  {accuracyRow("White", accuracy.result.white)}
                  {accuracyRow("Black", accuracy.result.black)}
                </div>
              ) : (
                <p className="text-[10px] text-(--text-tertiary)">
                  {accuracy.progress === "running"
                    ? "Evaluating positions with Stockfish…"
                    : "Engine analysis unavailable."}
                </p>
              )}

              {/* CAPS Accuracy Engine circular gauges & rating estimates (#683) */}
              {capsAccuracy && (
                <div className="grid grid-cols-2 gap-3 pt-2 border-t border-(--border)/60">
                  <div
                    data-testid="caps-gauge-white"
                    className="flex items-center gap-2.5 bg-(--bg) p-2 rounded-lg border border-(--border)"
                  >
                    <div className="relative w-9 h-9 shrink-0 flex items-center justify-center">
                      <svg className="w-9 h-9 -rotate-90" viewBox="0 0 36 36">
                        <path
                          className="text-(--border)"
                          strokeWidth="3.5"
                          stroke="currentColor"
                          fill="none"
                          d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                        />
                        <path
                          className="text-(--accent-primary)"
                          strokeDasharray={`${Math.round(capsAccuracy.whiteAccuracy)}, 100`}
                          strokeWidth="3.5"
                          strokeLinecap="round"
                          stroke="currentColor"
                          fill="none"
                          d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                        />
                      </svg>
                      <span className="absolute text-[9px] font-mono font-bold">
                        {Math.round(capsAccuracy.whiteAccuracy)}%
                      </span>
                    </div>
                    <div className="flex flex-col min-w-0">
                      <span className="text-[10px] font-bold text-(--text)">White CAPS</span>
                      <span className="text-[9px] font-mono text-(--text-tertiary)">
                        Est. {estimatePerformanceRating(capsAccuracy.whiteAccuracy)}
                      </span>
                    </div>
                  </div>

                  <div
                    data-testid="caps-gauge-black"
                    className="flex items-center gap-2.5 bg-(--bg) p-2 rounded-lg border border-(--border)"
                  >
                    <div className="relative w-9 h-9 shrink-0 flex items-center justify-center">
                      <svg className="w-9 h-9 -rotate-90" viewBox="0 0 36 36">
                        <path
                          className="text-(--border)"
                          strokeWidth="3.5"
                          stroke="currentColor"
                          fill="none"
                          d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                        />
                        <path
                          className="text-(--accent-primary)"
                          strokeDasharray={`${Math.round(capsAccuracy.blackAccuracy)}, 100`}
                          strokeWidth="3.5"
                          strokeLinecap="round"
                          stroke="currentColor"
                          fill="none"
                          d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                        />
                      </svg>
                      <span className="absolute text-[9px] font-mono font-bold">
                        {Math.round(capsAccuracy.blackAccuracy)}%
                      </span>
                    </div>
                    <div className="flex flex-col min-w-0">
                      <span className="text-[10px] font-bold text-(--text)">Black CAPS</span>
                      <span className="text-[9px] font-mono text-(--text-tertiary)">
                        Est. {estimatePerformanceRating(capsAccuracy.blackAccuracy)}
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="flex-1 min-h-0 overflow-y-auto rounded-xl bg-(--bg-secondary) border border-(--border)">
            {moves.length === 0 ? (
              <p className="text-xs text-(--text-tertiary) text-center p-4">
                Paste a PGN, drop a .pgn file, or load a match code to begin.
              </p>
            ) : (
              <VariationMoveList
                tree={tree}
                activeNodeId={activeNode.id}
                onSelectNode={selectNode}
                onPromote={handlePromoteVariation}
                onDelete={handleDeleteVariation}
                onComment={handleComment}
                renderQuality={(nodeId) => {
                  const index = mainlineIndexByNodeId.get(nodeId);
                  return index === undefined ? null : qualityBadge(index);
                }}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
