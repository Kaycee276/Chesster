import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Chess } from "chess.js";
import {
	ArrowLeft,
	BarChart3,
	BookOpen,
	Check,
	ChevronDown,
	ChevronUp,
	Copy,
	Eye,
	FileText,
	GripVertical,
	Loader2,
	Lock,
	Plus,
	RotateCw,
	Settings,
	Share2,
	Trash2,
	X,
} from "lucide-react";
import { BoardAnnotations } from "../components/BoardAnnotations";
import ConfirmModal from "../components/ConfirmModal";
import EvaluationBar from "../components/EvaluationBar";
import { MoveList } from "../components/MoveList";
import MoveNavigator from "../components/MoveNavigator";
import PromotionModal from "../components/PromotionModal";
import { useStockfishEvaluation } from "../hooks/useStockfishEvaluation";
import { useToastStore } from "../store/toastStore";
import { useWalletStore } from "../store/walletStore";
import type { AnnotationArrow, AnnotationColor, SquareHighlight } from "../types/chess";
import {
	INITIAL_BOARD,
	algebraicToSquare,
	applyMove,
	getPossibleMoves,
	parseFen,
	squareToAlgebraic,
	validateFenPosition,
} from "../utils/chessUtils";
import { toEngineFen } from "../utils/engineEvaluation";
import { parsePgn, type ReplayedMove } from "../utils/pgnParser";
import {
	addChapter,
	createStudy,
	deleteChapter,
	deleteStudy,
	getStudy,
	reorderChapters,
	updateChapter,
	updateStudy,
	type ChapterAnnotations,
	type ChapterInput,
	type ChapterOrientation,
	type PlyAnnotation,
	type Study,
	type StudyChapter,
	type StudyDetail,
	type StudyVisibility,
} from "../api/studyApi";

const DEFAULT_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const AUTOSAVE_DELAY_MS = 800;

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

const VISIBILITY_BADGE: Record<StudyVisibility, { label: string; className: string }> = {
	public: { label: "Public", className: "border-emerald-500/40 bg-emerald-500/10 text-emerald-400" },
	unlisted: { label: "Unlisted", className: "border-amber-500/40 bg-amber-500/10 text-amber-400" },
	private: { label: "Private", className: "border-red-500/40 bg-red-500/10 text-red-400" },
};

type SaveStatus = "idle" | "unsaved" | "saving" | "saved" | "error";

interface ChapterLine {
	moves: ReplayedMove[];
	startBoard: string[][];
	startTurn: "white" | "black";
	error: string | null;
}

function colorFromModifiers(event: {
	shiftKey: boolean;
	altKey: boolean;
	ctrlKey: boolean;
	metaKey: boolean;
}): AnnotationColor {
	if (event.shiftKey) return "green";
	if (event.altKey) return "red";
	if (event.ctrlKey || event.metaKey) return "yellow";
	return "blue";
}

function toggleHighlightIn(
	list: SquareHighlight[],
	row: number,
	col: number,
	color: AnnotationColor,
): SquareHighlight[] {
	const index = list.findIndex((item) => item.row === row && item.col === col);
	if (index === -1) return [...list, { row, col, color }];
	if (list[index].color === color) return list.filter((_, i) => i !== index);
	const next = [...list];
	next[index] = { row, col, color };
	return next;
}

function toggleArrowIn(
	list: AnnotationArrow[],
	from: [number, number],
	to: [number, number],
	color: AnnotationColor,
): AnnotationArrow[] {
	const index = list.findIndex(
		(item) =>
			item.from[0] === from[0] &&
			item.from[1] === from[1] &&
			item.to[0] === to[0] &&
			item.to[1] === to[1],
	);
	if (index === -1) return [...list, { from, to, color }];
	if (list[index].color === color) return list.filter((_, i) => i !== index);
	const next = [...list];
	next[index] = { from, to, color };
	return next;
}

/** Replays a chapter's SAN move text from its starting position with chess.js. */
function buildChapterLine(initialFen: string, pgn: string): ChapterLine {
	let startFen = initialFen?.trim() || DEFAULT_FEN;
	let parseError: string | null = null;
	let startBoard = INITIAL_BOARD;
	let startTurn: "white" | "black" = "white";

	try {
		const parsed = parseFen(startFen);
		startBoard = parsed.board;
		startTurn = parsed.turn;
	} catch {
		parseError = "This chapter has an invalid starting FEN; showing the standard board.";
		startFen = DEFAULT_FEN;
		startBoard = INITIAL_BOARD;
		startTurn = "white";
	}

	const { sanMoves } = parsePgn(pgn || "");
	if (sanMoves.length === 0) {
		return { moves: [], startBoard, startTurn, error: parseError };
	}

	const chess = new Chess(startFen);
	const moves: ReplayedMove[] = [];
	let moveError: string | null = parseError;

	for (let index = 0; index < sanMoves.length; index++) {
		const token = sanMoves[index].replace(/[!?]+$/g, "");
		try {
			const move = chess.move(token);
			if (!move) throw new Error(`illegal move "${sanMoves[index]}"`);
			moves.push({
				moveNumber: Math.floor(index / 2) + 1,
				color: move.color === "w" ? "white" : "black",
				san: move.san,
				from: algebraicToSquare(move.from),
				to: algebraicToSquare(move.to),
				piece: move.piece.toUpperCase(),
				isCapture: Boolean(move.captured),
				isCheck: chess.inCheck(),
				isCheckmate: chess.isCheckmate(),
				boardAfter: parseFen(chess.fen()).board,
			});
		} catch (err) {
			moveError = err instanceof Error ? err.message : `Invalid move at ply ${index + 1}`;
			break;
		}
	}

	return { moves, startBoard, startTurn, error: moveError };
}

function plyLabel(index: number, moves: ReplayedMove[]): string {
	if (index < 0) return "Starting position";
	const move = moves[index];
	if (!move) return `Ply ${index + 1}`;
	return `${move.moveNumber}${move.color === "white" ? "." : "..."} ${move.san}`;
}

interface AddChapterModalProps {
	studyId: string;
	onClose: () => void;
	onCreated: (chapter: StudyChapter) => void;
}

function AddChapterModal({ studyId, onClose, onCreated }: AddChapterModalProps) {
	const addToast = useToastStore((state) => state.addToast);
	const [title, setTitle] = useState("");
	const [source, setSource] = useState<"position" | "fen" | "pgn">("position");
	const [fen, setFen] = useState("");
	const [pgn, setPgn] = useState("");
	const [orientation, setOrientation] = useState<ChapterOrientation>("white");
	const [validationError, setValidationError] = useState<string | null>(null);
	const [submitting, setSubmitting] = useState(false);

	const handleSubmit = async (event: React.FormEvent) => {
		event.preventDefault();
		setValidationError(null);

		let initialFen = DEFAULT_FEN;
		let chapterPgn = "";
		if (source === "fen") {
			const trimmed = fen.trim();
			const check = validateFenPosition(trimmed);
			if (!trimmed || !check.valid) {
				setValidationError(check.error || "Enter a valid FEN position.");
				return;
			}
			initialFen = trimmed;
		} else if (source === "pgn") {
			if (!pgn.trim()) {
				setValidationError("Paste PGN moves to create a chapter.");
				return;
			}
			const parsed = parsePgn(pgn);
			const fenHeader = parsed.headers.FEN?.trim();
			if (fenHeader && validateFenPosition(fenHeader).valid) {
				initialFen = fenHeader;
			}
			const line = buildChapterLine(initialFen, pgn);
			if (line.error) {
				setValidationError(line.error);
				return;
			}
			if (line.moves.length === 0) {
				setValidationError("No valid moves were found in the PGN.");
				return;
			}
			chapterPgn = parsed.sanMoves.join(" ");
		}

		setSubmitting(true);
		try {
			const chapter = await addChapter(studyId, {
				title: title.trim() || undefined,
				initialFen,
				pgn: chapterPgn,
				orientation,
			});
			onCreated(chapter);
		} catch (err) {
			addToast(err instanceof Error ? err.message : "Failed to add chapter", "error");
		} finally {
			setSubmitting(false);
		}
	};

	return (
		<div
			className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
			onClick={onClose}
		>
			<div
				role="dialog"
				aria-modal="true"
				aria-labelledby="add-chapter-title"
				className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-(--border) bg-(--bg) shadow-2xl"
				onClick={(event) => event.stopPropagation()}
			>
				<div className="flex items-center justify-between border-b border-(--border) px-4 py-3">
					<h2 id="add-chapter-title" className="text-sm font-bold uppercase tracking-wide">
						Add Chapter
					</h2>
					<button
						type="button"
						onClick={onClose}
						aria-label="Close add chapter dialog"
						className="rounded-lg p-1 text-(--text-tertiary) transition-colors hover:bg-(--bg-secondary) hover:text-(--text)"
					>
						<X size={18} />
					</button>
				</div>
				<form onSubmit={handleSubmit} className="flex flex-col gap-3 overflow-y-auto p-4">
					<label className="flex flex-col gap-1 text-xs font-semibold text-(--text-secondary)">
						Chapter title
						<input
							value={title}
							onChange={(event) => setTitle(event.target.value)}
							maxLength={120}
							placeholder="e.g. Najdorf 6. Bg5"
							className="rounded-lg border border-(--border) bg-(--bg-secondary) px-3 py-2 text-sm font-normal text-(--text) focus:border-(--accent-primary)/60 focus:outline-none"
						/>
					</label>

					<div className="flex flex-col gap-1 text-xs font-semibold text-(--text-secondary)">
						<span>Start from</span>
						<div className="grid grid-cols-3 gap-2">
							{(
								[
									["position", "Starting Position"],
									["fen", "Custom FEN"],
									["pgn", "PGN"],
								] as const
							).map(([value, label]) => (
								<button
									key={value}
									type="button"
									aria-pressed={source === value}
									onClick={() => {
										setSource(value);
										setValidationError(null);
									}}
									className={`rounded-lg border px-2 py-2 text-[11px] font-semibold transition-colors ${
										source === value
											? "border-(--accent-primary) bg-(--accent-primary)/15 text-(--accent-primary)"
											: "border-(--border) bg-(--bg-secondary) text-(--text-secondary) hover:text-(--text)"
									}`}
								>
									{label}
								</button>
							))}
						</div>
					</div>

					{source === "fen" && (
						<label className="flex flex-col gap-1 text-xs font-semibold text-(--text-secondary)">
							FEN
							<input
								value={fen}
								onChange={(event) => setFen(event.target.value)}
								placeholder={DEFAULT_FEN}
								className="rounded-lg border border-(--border) bg-(--bg-secondary) px-3 py-2 font-mono text-xs font-normal text-(--text) focus:border-(--accent-primary)/60 focus:outline-none"
							/>
						</label>
					)}

					{source === "pgn" && (
						<label className="flex flex-col gap-1 text-xs font-semibold text-(--text-secondary)">
							PGN moves
							<textarea
								value={pgn}
								onChange={(event) => setPgn(event.target.value)}
								rows={6}
								placeholder="1. e4 c5 2. Nf3 d6 3. d4 cxd4"
								className="rounded-lg border border-(--border) bg-(--bg-secondary) p-2 font-mono text-xs font-normal text-(--text) focus:border-(--accent-primary)/60 focus:outline-none"
							/>
						</label>
					)}

					<label className="flex flex-col gap-1 text-xs font-semibold text-(--text-secondary)">
						Board orientation
						<select
							value={orientation}
							onChange={(event) => setOrientation(event.target.value as ChapterOrientation)}
							className="rounded-lg border border-(--border) bg-(--bg-secondary) px-3 py-2 text-sm font-normal text-(--text) focus:border-(--accent-primary)/60 focus:outline-none"
						>
							<option value="white">White at bottom</option>
							<option value="black">Black at bottom</option>
						</select>
					</label>

					{validationError && (
						<p role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
							{validationError}
						</p>
					)}

					<div className="flex items-center justify-end gap-2 pt-1">
						<button
							type="button"
							onClick={onClose}
							className="rounded-lg border border-(--border) px-3 py-2 text-xs font-semibold text-(--text-secondary) hover:text-(--text)"
						>
							Cancel
						</button>
						<button
							type="submit"
							disabled={submitting}
							className="flex items-center gap-1.5 rounded-lg bg-(--accent-primary) px-4 py-2 text-xs font-bold text-white transition-colors hover:bg-(--accent-dark) disabled:opacity-50"
						>
							{submitting && <Loader2 size={13} className="animate-spin" />}
							Create Chapter
						</button>
					</div>
				</form>
			</div>
		</div>
	);
}

interface StudySettingsModalProps {
	study: Study;
	onClose: () => void;
	onUpdated: (study: Study) => void;
}

function StudySettingsModal({ study, onClose, onUpdated }: StudySettingsModalProps) {
	const addToast = useToastStore((state) => state.addToast);
	const [title, setTitle] = useState(study.title);
	const [description, setDescription] = useState(study.description || "");
	const [visibility, setVisibility] = useState<StudyVisibility>(study.visibility);
	const [tagsInput, setTagsInput] = useState((study.tags || []).join(", "));
	const [submitting, setSubmitting] = useState(false);

	const handleSubmit = async (event: React.FormEvent) => {
		event.preventDefault();
		if (!title.trim()) {
			addToast("Study title is required", "error");
			return;
		}
		setSubmitting(true);
		try {
			const updated = await updateStudy(study.id, {
				title: title.trim(),
				description: description.trim(),
				visibility,
				tags: tagsInput
					.split(",")
					.map((tag) => tag.trim())
					.filter(Boolean)
					.slice(0, 10),
			});
			addToast("Study updated", "success");
			onUpdated(updated);
		} catch (err) {
			addToast(err instanceof Error ? err.message : "Failed to update study", "error");
		} finally {
			setSubmitting(false);
		}
	};

	return (
		<div
			className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
			onClick={onClose}
		>
			<div
				role="dialog"
				aria-modal="true"
				aria-labelledby="study-settings-title"
				className="flow-root w-full max-w-md overflow-hidden rounded-2xl border border-(--border) bg-(--bg) shadow-2xl"
				onClick={(event) => event.stopPropagation()}
			>
				<div className="flex items-center justify-between border-b border-(--border) px-4 py-3">
					<h2 id="study-settings-title" className="text-sm font-bold uppercase tracking-wide">
						Study Settings
					</h2>
					<button
						type="button"
						onClick={onClose}
						aria-label="Close study settings dialog"
						className="rounded-lg p-1 text-(--text-tertiary) hover:bg-(--bg-secondary) hover:text-(--text)"
					>
						<X size={18} />
					</button>
				</div>
				<form onSubmit={handleSubmit} className="flex flex-col gap-3 p-4">
					<label className="flex flex-col gap-1 text-xs font-semibold text-(--text-secondary)">
						Title
						<input
							value={title}
							onChange={(event) => setTitle(event.target.value)}
							maxLength={120}
							className="rounded-lg border border-(--border) bg-(--bg-secondary) px-3 py-2 text-sm font-normal text-(--text) focus:border-(--accent-primary)/60 focus:outline-none"
						/>
					</label>
					<label className="flex flex-col gap-1 text-xs font-semibold text-(--text-secondary)">
						Description
						<textarea
							value={description}
							onChange={(event) => setDescription(event.target.value)}
							maxLength={2000}
							rows={2}
							className="resize-none rounded-lg border border-(--border) bg-(--bg-secondary) px-3 py-2 text-sm font-normal text-(--text) focus:border-(--accent-primary)/60 focus:outline-none"
						/>
					</label>
					<label className="flex flex-col gap-1 text-xs font-semibold text-(--text-secondary)">
						Visibility
						<select
							value={visibility}
							onChange={(event) => setVisibility(event.target.value as StudyVisibility)}
							className="rounded-lg border border-(--border) bg-(--bg-secondary) px-3 py-2 text-sm font-normal text-(--text) focus:border-(--accent-primary)/60 focus:outline-none"
						>
							<option value="private">Private</option>
							<option value="unlisted">Unlisted</option>
							<option value="public">Public</option>
						</select>
					</label>
					<label className="flex flex-col gap-1 text-xs font-semibold text-(--text-secondary)">
						Tags
						<input
							value={tagsInput}
							onChange={(event) => setTagsInput(event.target.value)}
							placeholder="opening, tactics"
							className="rounded-lg border border-(--border) bg-(--bg-secondary) px-3 py-2 text-sm font-normal text-(--text) focus:border-(--accent-primary)/60 focus:outline-none"
						/>
					</label>
					<div className="flex justify-end gap-2 pt-1">
						<button
							type="button"
							onClick={onClose}
							className="rounded-lg border border-(--border) px-3 py-2 text-xs font-semibold text-(--text-secondary) hover:text-(--text)"
						>
							Cancel
						</button>
						<button
							type="submit"
							disabled={submitting}
							className="flex items-center gap-1.5 rounded-lg bg-(--accent-primary) px-4 py-2 text-xs font-bold text-white hover:bg-(--accent-dark) disabled:opacity-50"
						>
							{submitting && <Loader2 size={13} className="animate-spin" />}
							Save Changes
						</button>
					</div>
				</form>
			</div>
		</div>
	);
}

export default function StudyViewerPage() {
	const { studyId } = useParams<{ studyId: string }>();
	const navigate = useNavigate();
	const addToast = useToastStore((state) => state.addToast);
	const { address, isConnected } = useWalletStore();

	const [study, setStudy] = useState<StudyDetail | null>(null);
	const [chapters, setChapters] = useState<StudyChapter[]>([]);
	const [annotationMaps, setAnnotationMaps] = useState<Record<string, ChapterAnnotations>>({});
	const [loading, setLoading] = useState(Boolean(studyId));
	const [error, setError] = useState<string | null>(studyId ? null : "Study not found");
	const [activeChapterId, setActiveChapterId] = useState<string | null>(null);

	const [currentIndex, setCurrentIndex] = useState(-1);
	const [isPlaying, setIsPlaying] = useState(false);
	const [branch, setBranch] = useState<ReplayedMove[] | null>(null);
	const [selectedSquare, setSelectedSquare] = useState<[number, number] | null>(null);
	const [promotionPending, setPromotionPending] = useState<{
		from: [number, number];
		to: [number, number];
	} | null>(null);
	const [isFlipped, setIsFlipped] = useState(false);
	const [showEval, setShowEval] = useState(false);
	const [showAddChapter, setShowAddChapter] = useState(false);
	const [showSettings, setShowSettings] = useState(false);
	const [showDeleteStudy, setShowDeleteStudy] = useState(false);
	const [chapterToDelete, setChapterToDelete] = useState<StudyChapter | null>(null);
	const [draggedChapterId, setDraggedChapterId] = useState<string | null>(null);
	const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
	const [cloning, setCloning] = useState(false);

	const boardRef = useRef<HTMLDivElement>(null);
	const [boardPx, setBoardPx] = useState(480);
	const rightDragRef = useRef<{ row: number; col: number; color: AnnotationColor } | null>(null);
	const pendingSaveRef = useRef<{
		chapterId: string;
		patch: ChapterInput;
		timer: ReturnType<typeof setTimeout> | null;
	} | null>(null);
	const mountedRef = useRef(true);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			const pending = pendingSaveRef.current;
			if (pending?.timer) clearTimeout(pending.timer);
		};
	}, []);

	useEffect(() => {
		let cancelled = false;
		if (!studyId) return;
		const load = async () => {
			setLoading(true);
			setError(null);
			try {
				const detail = await getStudy(studyId);
				if (cancelled) return;
				const ordered = [...(detail.chapters || [])].sort(
					(a, b) => a.order_index - b.order_index,
				);
				const maps: Record<string, ChapterAnnotations> = {};
				for (const chapter of ordered) maps[chapter.id] = chapter.annotations || {};
				setStudy(detail);
				setChapters(ordered);
				setAnnotationMaps(maps);
				setActiveChapterId(ordered[0]?.id ?? null);
				setCurrentIndex(-1);
				setBranch(null);
				setSelectedSquare(null);
			} catch (err) {
				if (!cancelled) {
					setError(err instanceof Error ? err.message : "Failed to load study");
				}
			} finally {
				if (!cancelled) setLoading(false);
			}
		};
		queueMicrotask(() => {
			if (!cancelled) void load();
		});
		return () => {
			cancelled = true;
		};
	}, [studyId]);

	useEffect(() => {
		const el = boardRef.current;
		if (!el) return;
		const update = () => {
			const size = Math.min(el.clientWidth, el.clientHeight);
			if (size > 0) setBoardPx(size);
		};
		update();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(update);
		observer.observe(el);
		return () => observer.disconnect();
	}, [loading, activeChapterId]);

	const isOwner = Boolean(address && study && study.owner_wallet === address);
	const activeChapter = useMemo(
		() => chapters.find((chapter) => chapter.id === activeChapterId) ?? null,
		[chapters, activeChapterId],
	);

	const chapterLine = useMemo<ChapterLine>(() => {
		if (!activeChapter) {
			return { moves: [], startBoard: INITIAL_BOARD, startTurn: "white", error: null };
		}
		return buildChapterLine(activeChapter.initial_fen, activeChapter.pgn);
	}, [activeChapter]);

	const moves = chapterLine.moves;
	const baseBoard =
		currentIndex === -1
			? chapterLine.startBoard
			: moves[currentIndex]?.boardAfter ?? chapterLine.startBoard;
	const currentBoard =
		branch && branch.length > 0 ? branch[branch.length - 1].boardAfter : baseBoard;
	const pliesPlayed = currentIndex + 1 + (branch?.length ?? 0);
	const turnToMove: "white" | "black" =
		pliesPlayed % 2 === 0
			? chapterLine.startTurn
			: chapterLine.startTurn === "white"
				? "black"
				: "white";

	const activeAnnotations = activeChapter
		? annotationMaps[activeChapter.id] ?? activeChapter.annotations ?? {}
		: {};
	const plyAnnotation: PlyAnnotation = activeAnnotations[String(currentIndex)] ?? {};
	const currentFen = useMemo(
		() => toEngineFen(currentBoard, turnToMove),
		[currentBoard, turnToMove],
	);
	const { status: engineStatus, evaluation } = useStockfishEvaluation(currentFen, {
		enabled: showEval && Boolean(currentFen),
	});

	const persistChapter = useCallback(
		async (chapterId: string, patch: ChapterInput): Promise<boolean> => {
			if (!studyId) return false;
			setSaveStatus("saving");
			try {
				await updateChapter(studyId, chapterId, patch);
				return true;
			} catch (err) {
				if (mountedRef.current) {
					setSaveStatus("error");
					addToast(err instanceof Error ? err.message : "Failed to save chapter", "error");
				}
				return false;
			}
		},
		[studyId, addToast],
	);

	const flushPendingSave = useCallback(async () => {
		const pending = pendingSaveRef.current;
		if (!pending) return;
		if (pending.timer) clearTimeout(pending.timer);
		pendingSaveRef.current = null;
		const ok = await persistChapter(pending.chapterId, pending.patch);
		if (!mountedRef.current) return;
		if (pendingSaveRef.current) {
			setSaveStatus("unsaved");
		} else {
			setSaveStatus(ok ? "saved" : "error");
		}
	}, [persistChapter]);

	const scheduleSave = useCallback(
		(chapterId: string, patch: ChapterInput) => {
			const previous = pendingSaveRef.current;
			if (previous) {
				if (previous.timer) clearTimeout(previous.timer);
				if (previous.chapterId === chapterId) {
					pendingSaveRef.current = {
						chapterId,
						patch: { ...previous.patch, ...patch },
						timer: setTimeout(() => {
							void flushPendingSave();
						}, AUTOSAVE_DELAY_MS),
					};
					setSaveStatus("unsaved");
					return;
				}
				pendingSaveRef.current = null;
				void persistChapter(previous.chapterId, previous.patch);
			}
			pendingSaveRef.current = {
				chapterId,
				patch,
				timer: setTimeout(() => {
					void flushPendingSave();
				}, AUTOSAVE_DELAY_MS),
			};
			setSaveStatus("unsaved");
		},
		[flushPendingSave, persistChapter],
	);

	const selectChapter = (chapterId: string) => {
		if (chapterId === activeChapterId) return;
		void flushPendingSave();
		setActiveChapterId(chapterId);
		setCurrentIndex(-1);
		setBranch(null);
		setSelectedSquare(null);
		setPromotionPending(null);
		setIsPlaying(false);
	};

	const updatePlyAnnotation = (updater: (current: PlyAnnotation) => PlyAnnotation) => {
		if (!activeChapter) return;
		const chapterId = activeChapter.id;
		const currentMap = annotationMaps[chapterId] ?? activeChapter.annotations ?? {};
		const key = String(currentIndex);
		const updated = updater(currentMap[key] ?? {});
		const nextMap = { ...currentMap, [key]: updated };
		if (
			!updated.comment?.trim() &&
			!(updated.highlights && updated.highlights.length > 0) &&
			!(updated.arrows && updated.arrows.length > 0)
		) {
			delete nextMap[key];
		}
		setAnnotationMaps((previous) => ({ ...previous, [chapterId]: nextMap }));
		if (isOwner) scheduleSave(chapterId, { annotations: nextMap });
	};

	const handleNotesChange = (value: string) => {
		if (!activeChapter || !isOwner) return;
		const chapterId = activeChapter.id;
		setChapters((previous) =>
			previous.map((chapter) =>
				chapter.id === chapterId ? { ...chapter, notes: value } : chapter,
			),
		);
		scheduleSave(chapterId, { notes: value });
	};

	const goToMove = (index: number) => {
		setIsPlaying(false);
		setBranch(null);
		setSelectedSquare(null);
		setPromotionPending(null);
		setCurrentIndex(Math.max(-1, Math.min(moves.length - 1, index)));
	};

	const commitBranchMove = (
		from: [number, number],
		to: [number, number],
		promotion?: string,
	) => {
		const { board: nextBoard, piece, isCapture } = applyMove(
			currentBoard,
			from,
			to,
			promotion,
		);
		const move: ReplayedMove = {
			moveNumber: Math.floor(pliesPlayed / 2) + 1,
			color: turnToMove,
			san: `${squareToAlgebraic(from)}-${squareToAlgebraic(to)}${
				promotion ? `=${promotion.toUpperCase()}` : ""
			}`,
			from,
			to,
			piece,
			isCapture,
			isCheck: false,
			isCheckmate: false,
			boardAfter: nextBoard,
		};
		setBranch((previous) => [...(previous ?? []), move]);
		setSelectedSquare(null);
	};

	const handlePromote = (piece: string) => {
		if (!promotionPending) return;
		commitBranchMove(promotionPending.from, promotionPending.to, piece);
		setPromotionPending(null);
	};

	const isPieceOfColor = (piece: string, color: "white" | "black") =>
		piece !== "." &&
		(color === "white" ? piece === piece.toUpperCase() : piece === piece.toLowerCase());

	const handleSquareClick = (row: number, col: number) => {
		if (promotionPending) return;
		const piece = currentBoard[row][col];

		if (!selectedSquare) {
			if (piece === "." || !isPieceOfColor(piece, turnToMove)) return;
			setSelectedSquare([row, col]);
			return;
		}

		if (selectedSquare[0] === row && selectedSquare[1] === col) {
			setSelectedSquare(null);
			return;
		}

		if (isPieceOfColor(piece, turnToMove)) {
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

	const squareFromClientPoint = (clientX: number, clientY: number): [number, number] | null => {
		const el = boardRef.current;
		if (!el) return null;
		const rect = el.getBoundingClientRect();
		if (rect.width === 0 || rect.height === 0) return null;
		const x = clientX - rect.left;
		const y = clientY - rect.top;
		if (x < 0 || y < 0 || x >= rect.width || y >= rect.height) return null;
		const colIndex = Math.min(7, Math.floor((x / rect.width) * 8));
		const rowIndex = Math.min(7, Math.floor((y / rect.height) * 8));
		return [isFlipped ? 7 - rowIndex : rowIndex, isFlipped ? 7 - colIndex : colIndex];
	};

	const handleSquareMouseDown = (
		event: React.MouseEvent,
		row: number,
		col: number,
	) => {
		if (event.button !== 2) return;
		event.preventDefault();
		rightDragRef.current = { row, col, color: colorFromModifiers(event) };
	};

	const handleBoardMouseUp = (event: React.MouseEvent) => {
		if (event.button !== 2) return;
		const start = rightDragRef.current;
		rightDragRef.current = null;
		if (!start) return;
		const target = squareFromClientPoint(event.clientX, event.clientY);
		if (!target) return;
		const [row, col] = target;
		if (row === start.row && col === start.col) {
			updatePlyAnnotation((previous) => ({
				...previous,
				highlights: toggleHighlightIn(
					previous.highlights ?? [],
					row,
					col,
					start.color,
				),
			}));
		} else {
			updatePlyAnnotation((previous) => ({
				...previous,
				arrows: toggleArrowIn(
					previous.arrows ?? [],
					[start.row, start.col],
					[row, col],
					start.color,
				),
			}));
		}
	};

	const handleChapterCreated = (chapter: StudyChapter) => {
		setChapters((previous) =>
			[...previous, chapter].sort((a, b) => a.order_index - b.order_index),
		);
		setAnnotationMaps((previous) => ({
			...previous,
			[chapter.id]: chapter.annotations || {},
		}));
		setActiveChapterId(chapter.id);
		setCurrentIndex(-1);
		setBranch(null);
		setSelectedSquare(null);
		setPromotionPending(null);
		setIsPlaying(false);
		setShowAddChapter(false);
		addToast("Chapter added", "success");
	};

	const reorderChaptersLocal = async (next: StudyChapter[]) => {
		if (!studyId) return;
		const previous = chapters;
		const ordered = next.map((chapter, index) => ({ ...chapter, order_index: index }));
		setChapters(ordered);
		try {
			await reorderChapters(studyId, ordered.map((chapter) => chapter.id));
		} catch (err) {
			setChapters(previous);
			addToast(err instanceof Error ? err.message : "Failed to reorder chapters", "error");
		}
	};

	const moveChapter = (chapterId: string, direction: -1 | 1) => {
		const index = chapters.findIndex((chapter) => chapter.id === chapterId);
		const target = index + direction;
		if (index < 0 || target < 0 || target >= chapters.length) return;
		const next = [...chapters];
		[next[index], next[target]] = [next[target], next[index]];
		void reorderChaptersLocal(next);
	};

	const handleDropChapter = (targetId: string) => {
		if (!draggedChapterId || draggedChapterId === targetId) return;
		const from = chapters.findIndex((chapter) => chapter.id === draggedChapterId);
		const to = chapters.findIndex((chapter) => chapter.id === targetId);
		if (from < 0 || to < 0) return;
		const next = [...chapters];
		const [moved] = next.splice(from, 1);
		next.splice(to, 0, moved);
		setDraggedChapterId(null);
		void reorderChaptersLocal(next);
	};

	const confirmDeleteChapter = async () => {
		if (!chapterToDelete || !studyId) return;
		const target = chapterToDelete;
		setChapterToDelete(null);
		try {
			await deleteChapter(studyId, target.id);
			const pending = pendingSaveRef.current;
			if (pending?.chapterId === target.id) {
				if (pending.timer) clearTimeout(pending.timer);
				pendingSaveRef.current = null;
				setSaveStatus("idle");
			}
			const remaining = chapters.filter((chapter) => chapter.id !== target.id);
			setChapters(remaining);
			setAnnotationMaps((previous) => {
				const next = { ...previous };
				delete next[target.id];
				return next;
			});
			if (activeChapterId === target.id) {
				setActiveChapterId(remaining[0]?.id ?? null);
				setCurrentIndex(-1);
				setBranch(null);
				setSelectedSquare(null);
				setPromotionPending(null);
				setIsPlaying(false);
			}
			addToast("Chapter deleted", "success");
		} catch (err) {
			addToast(err instanceof Error ? err.message : "Failed to delete chapter", "error");
		}
	};

	const confirmDeleteStudy = async () => {
		if (!studyId) return;
		setShowDeleteStudy(false);
		try {
			await deleteStudy(studyId);
			addToast("Study deleted", "success");
			navigate("/studies");
		} catch (err) {
			addToast(err instanceof Error ? err.message : "Failed to delete study", "error");
		}
	};

	const handleCloneStudy = async () => {
		if (!study) return;
		if (!isConnected || !address) {
			addToast("Connect your wallet to clone this study", "info");
			return;
		}
		setCloning(true);
		try {
			await flushPendingSave();
			const clone = await createStudy({
				title: `Copy of ${study.title}`.slice(0, 120),
				description: study.description,
				visibility: "private",
				tags: study.tags,
			});
			for (const chapter of chapters) {
				await addChapter(clone.id, {
					title: chapter.title,
					initialFen: chapter.initial_fen,
					pgn: chapter.pgn,
					notes: chapter.notes,
					orientation: chapter.orientation,
					annotations: annotationMaps[chapter.id] ?? chapter.annotations ?? {},
				});
			}
			addToast("Study cloned to your account", "success");
			navigate(`/studies/${clone.id}`);
		} catch (err) {
			addToast(err instanceof Error ? err.message : "Failed to clone study", "error");
		} finally {
			setCloning(false);
		}
	};

	const handleShare = async () => {
		if (!study) return;
		const url = `${window.location.origin}/studies/${study.id}`;
		try {
			if (navigator.clipboard?.writeText) {
				await navigator.clipboard.writeText(url);
				addToast("Study link copied to clipboard", "success");
				return;
			}
		} catch {
			// Fall through to surfacing the URL.
		}
		addToast(url, "info");
	};

	const visibilityMeta = study
		? VISIBILITY_BADGE[study.visibility] ?? VISIBILITY_BADGE.private
		: VISIBILITY_BADGE.private;

	if (loading) {
		return (
			<div className="flex min-h-dvh items-center justify-center gap-2 bg-(--bg) text-sm text-(--text-secondary)">
				<Loader2 size={18} className="animate-spin" /> Loading study…
			</div>
		);
	}

	if (error || !study) {
		return (
			<div className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-(--bg) p-6 text-center">
				<BookOpen size={32} className="text-(--text-tertiary)" aria-hidden="true" />
				<p className="text-sm text-(--text-secondary)">{error || "Study not found"}</p>
				<Link
					to="/studies"
					className="rounded-lg border border-(--border) px-3 py-2 text-xs font-semibold hover:border-(--accent-primary)/60"
				>
					Back to studies
				</Link>
			</div>
		);
	}

	const pgnForNavigator =
		activeChapter?.pgn ||
		moves
			.map((move) => move.san)
			.join(" ");

	const saveStatusLabel: Record<SaveStatus, string> = {
		idle: "",
		unsaved: "Unsaved changes",
		saving: "Saving…",
		saved: "All changes saved",
		error: "Save failed",
	};

	return (
		<div className="flex min-h-dvh flex-col gap-2 bg-(--bg) p-2 sm:p-3 lg:h-dvh lg:overflow-hidden">
			{promotionPending && (
				<PromotionModal color={turnToMove} onSelect={handlePromote} />
			)}
			{showAddChapter && studyId && (
				<AddChapterModal
					studyId={studyId}
					onClose={() => setShowAddChapter(false)}
					onCreated={handleChapterCreated}
				/>
			)}
			{showSettings && (
				<StudySettingsModal
					study={study}
					onClose={() => setShowSettings(false)}
					onUpdated={(updated) => {
						setStudy((previous) => (previous ? { ...previous, ...updated } : previous));
						setShowSettings(false);
					}}
				/>
			)}
			{chapterToDelete && (
				<ConfirmModal
					title="Delete chapter"
					message={`Delete "${chapterToDelete.title}"? Its moves, arrows, and comments will be removed.`}
					confirmLabel="Delete Chapter"
					onConfirm={() => void confirmDeleteChapter()}
					onCancel={() => setChapterToDelete(null)}
				/>
			)}
			{showDeleteStudy && (
				<ConfirmModal
					title="Delete study"
					message={`Delete "${study.title}" and all of its chapters? This cannot be undone.`}
					confirmLabel="Delete Study"
					onConfirm={() => void confirmDeleteStudy()}
					onCancel={() => setShowDeleteStudy(false)}
				/>
			)}

			<header className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-(--border) bg-(--bg-secondary) px-3 py-2">
				<div className="flex min-w-0 items-center gap-2">
					<Link
						to="/studies"
						className="flex shrink-0 items-center gap-1 text-xs font-semibold text-(--text-secondary) hover:text-(--text)"
					>
						<ArrowLeft size={14} /> Studies
					</Link>
					<span className="h-4 w-px bg-(--border)" aria-hidden="true" />
					<div className="min-w-0">
						<div className="flex items-center gap-2">
							<h1 className="truncate text-sm font-bold">{study.title}</h1>
							<span
								className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${visibilityMeta.className}`}
							>
								{visibilityMeta.label}
							</span>
							{!isOwner && (
								<span className="shrink-0 rounded-full border border-(--border) px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-(--text-tertiary)">
									Read only
								</span>
							)}
						</div>
						<p className="truncate text-[10px] text-(--text-tertiary)">
							{study.description || "Interactive study workspace"}
						</p>
					</div>
				</div>
				<div className="flex flex-wrap items-center gap-1.5">
					{isOwner && saveStatusLabel[saveStatus] && (
						<span
							role="status"
							aria-live="polite"
							data-testid="save-status"
							className={`flex items-center gap-1 rounded-lg px-2 py-1 text-[10px] font-semibold ${
								saveStatus === "error"
									? "text-red-400"
									: saveStatus === "saved"
										? "text-emerald-400"
										: "text-amber-400"
							}`}
						>
							{saveStatus === "saved" && <Check size={11} />}
							{saveStatusLabel[saveStatus]}
						</span>
					)}
					<button
						type="button"
						onClick={() => void handleShare()}
						className="flex items-center gap-1 rounded-lg border border-(--border) bg-(--bg) px-2.5 py-1.5 text-[11px] font-semibold hover:border-(--accent-primary)/60"
					>
						<Share2 size={12} /> Share
					</button>
					<button
						type="button"
						onClick={() => void handleCloneStudy()}
						disabled={cloning}
						className="flex items-center gap-1 rounded-lg border border-(--border) bg-(--bg) px-2.5 py-1.5 text-[11px] font-semibold hover:border-(--accent-primary)/60 disabled:opacity-50"
					>
						{cloning ? (
							<Loader2 size={12} className="animate-spin" />
						) : (
							<Copy size={12} />
						)}
						Clone Study
					</button>
					{isOwner && (
						<>
							<button
								type="button"
								onClick={() => setShowSettings(true)}
								aria-label="Study settings"
								className="flex items-center gap-1 rounded-lg border border-(--border) bg-(--bg) px-2.5 py-1.5 text-[11px] font-semibold hover:border-(--accent-primary)/60"
							>
								<Settings size={12} /> Settings
							</button>
							<button
								type="button"
								onClick={() => setShowDeleteStudy(true)}
								aria-label="Delete study"
								className="flex items-center gap-1 rounded-lg border border-red-500/40 bg-red-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-red-400 hover:bg-red-500/20"
							>
								<Trash2 size={12} /> Delete
							</button>
						</>
					)}
				</div>
			</header>

			<div className="flex min-h-0 flex-1 flex-col gap-2 lg:flex-row">
				<aside className="flex shrink-0 flex-col gap-2 rounded-xl border border-(--border) bg-(--bg-secondary) p-2 lg:w-60 lg:overflow-y-auto">
					<div className="flex items-center justify-between px-1">
						<span className="text-[11px] font-bold uppercase tracking-wide text-(--text-secondary)">
							Chapters ({chapters.length})
						</span>
						{isOwner && (
							<button
								type="button"
								onClick={() => setShowAddChapter(true)}
								className="flex items-center gap-1 rounded-lg bg-(--accent-primary) px-2 py-1 text-[10px] font-bold text-white hover:bg-(--accent-dark)"
							>
								<Plus size={12} /> Add chapter
							</button>
						)}
					</div>
					{chapters.length === 0 ? (
						<p className="px-1 py-4 text-center text-[11px] text-(--text-tertiary)">
							{isOwner
								? "No chapters yet. Add one from a position, FEN, or PGN."
								: "This study has no chapters yet."}
						</p>
					) : (
						<ul className="flex flex-col gap-1">
							{chapters.map((chapter, index) => {
								const active = chapter.id === activeChapterId;
								return (
									<li
										key={chapter.id}
										draggable={isOwner}
										onDragStart={() => {
											if (isOwner) setDraggedChapterId(chapter.id);
										}}
										onDragOver={(event) => {
											if (isOwner) event.preventDefault();
										}}
										onDrop={(event) => {
											event.preventDefault();
											if (isOwner) handleDropChapter(chapter.id);
										}}
										onDragEnd={() => setDraggedChapterId(null)}
										className={`flex items-center gap-1 rounded-lg border px-1.5 py-1.5 transition-colors ${
											active
												? "border-(--accent-primary) bg-(--accent-primary)/10"
												: "border-transparent hover:border-(--border)"
										} ${draggedChapterId === chapter.id ? "opacity-50" : ""}`}
									>
										{isOwner && (
											<GripVertical
												size={12}
												className="shrink-0 cursor-grab text-(--text-tertiary)"
												aria-hidden="true"
											/>
										)}
										<button
											type="button"
											onClick={() => selectChapter(chapter.id)}
											aria-current={active ? "true" : undefined}
											className="min-w-0 flex-1 text-left"
										>
											<span className="block truncate text-xs font-semibold">
												{chapter.title}
											</span>
											<span className="text-[10px] text-(--text-tertiary)">
												Chapter {index + 1}
											</span>
										</button>
										{isOwner && (
											<div className="flex shrink-0 items-center gap-0.5">
												<button
													type="button"
													onClick={() => moveChapter(chapter.id, -1)}
													disabled={index === 0}
													aria-label={`Move ${chapter.title} up`}
													className="rounded p-1 text-(--text-tertiary) hover:text-(--text) disabled:opacity-30"
												>
													<ChevronUp size={12} />
												</button>
												<button
													type="button"
													onClick={() => moveChapter(chapter.id, 1)}
													disabled={index === chapters.length - 1}
													aria-label={`Move ${chapter.title} down`}
													className="rounded p-1 text-(--text-tertiary) hover:text-(--text) disabled:opacity-30"
												>
													<ChevronDown size={12} />
												</button>
												<button
													type="button"
													onClick={() => setChapterToDelete(chapter)}
													aria-label={`Delete ${chapter.title}`}
													className="rounded p-1 text-(--text-tertiary) hover:text-red-400"
												>
													<Trash2 size={12} />
												</button>
											</div>
										)}
									</li>
								);
							})}
						</ul>
					)}
					{!isOwner && (
						<div className="mt-auto rounded-lg border border-(--border) bg-(--bg) p-2 text-[10px] text-(--text-tertiary)">
							<Eye size={12} className="mb-1 inline" aria-hidden="true" /> You can explore
							moves and draw local arrows. Clone this study to save your own edits.
						</div>
					)}
				</aside>

				<main className="flex min-h-0 flex-1 flex-col gap-2">
					<div className="flex shrink-0 items-center justify-between gap-2 rounded-xl border border-(--border) bg-(--bg-secondary) px-3 py-1.5">
						<div className="flex min-w-0 items-center gap-2">
							<span className="truncate text-xs font-semibold">
								{activeChapter ? activeChapter.title : "No chapter selected"}
							</span>
							{chapterLine.error && (
								<span className="truncate text-[10px] text-amber-400" role="alert">
									{chapterLine.error}
								</span>
							)}
						</div>
						<div className="flex items-center gap-1">
							{branch && branch.length > 0 && (
								<button
									type="button"
									onClick={() => {
										setBranch(null);
										setSelectedSquare(null);
									}}
									className="rounded-lg border border-(--border) px-2 py-1 text-[10px] font-semibold text-(--text-secondary) hover:text-(--text)"
								>
									Back to chapter
								</button>
							)}
							<button
								type="button"
								onClick={() => setShowEval((value) => !value)}
								aria-pressed={showEval}
								title="Toggle Stockfish evaluation bar"
								className={`flex items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-semibold transition-colors ${
									showEval
										? "border-(--accent-primary) bg-(--accent-primary)/15 text-(--accent-primary)"
										: "border-(--border) text-(--text-secondary) hover:text-(--text)"
								}`}
							>
								<BarChart3 size={12} /> Eval
							</button>
							<button
								type="button"
								onClick={() => setIsFlipped((value) => !value)}
								title="Flip board orientation"
								aria-label="Flip board orientation"
								className="rounded-lg border border-(--border) p-1 text-(--text-secondary) hover:text-(--text)"
							>
								<RotateCw size={12} />
							</button>
						</div>
					</div>

					<div className="flex min-h-0 flex-1 items-center justify-center gap-2 overflow-hidden">
						{showEval && (
							<div className="flex flex-col items-center gap-1">
								{engineStatus === "error" || engineStatus === "unsupported" ? (
									<span className="text-[10px] text-(--text-tertiary)">Engine unavailable</span>
								) : (
									<EvaluationBar
										scoreCp={evaluation?.scoreCp ?? 0}
										mate={evaluation?.mate ?? null}
										orientation={isFlipped ? "black" : "white"}
										depth={evaluation?.depth}
										loading={!evaluation && engineStatus === "loading"}
									/>
								)}
							</div>
						)}
						<div className="w-full max-w-[min(88vw,64vh)] aspect-square">
							<div
								ref={boardRef}
								onMouseUp={handleBoardMouseUp}
								onContextMenu={(event) => event.preventDefault()}
								className="relative grid h-full w-full select-none grid-cols-8 grid-rows-8 overflow-hidden rounded-sm shadow-2xl"
							>
								{Array.from({ length: 8 }, (_, displayRow) =>
									Array.from({ length: 8 }, (_, displayCol) => {
										const row = isFlipped ? 7 - displayRow : displayRow;
										const col = isFlipped ? 7 - displayCol : displayCol;
										const piece = currentBoard[row][col];
										const isLight = (row + col) % 2 === 0;
										const selected =
											selectedSquare !== null &&
											selectedSquare[0] === row &&
											selectedSquare[1] === col;
										const possible = selectedSquare
											? getPossibleMoves(currentBoard, selectedSquare, turnToMove).some(
													([r, c]) => r === row && c === col,
												)
											: false;
										const isCaptureTarget = possible && piece !== ".";
										return (
											<button
												key={`${row}-${col}`}
												type="button"
												aria-label={squareToAlgebraic([row, col])}
												aria-pressed={selected}
												onMouseDown={(event) => handleSquareMouseDown(event, row, col)}
												onClick={() => handleSquareClick(row, col)}
												className={`relative flex items-center justify-center transition-[filter] hover:brightness-110 focus-visible:z-20 focus-visible:outline-2 focus-visible:outline-(--accent-primary) ${
													isLight ? "bg-(--sq-light)" : "bg-(--sq-dark)"
												} ${selected ? "square-selected bg-yellow-400/75" : ""}`}
											>
												{possible && !isCaptureTarget && (
													<span className="pointer-events-none absolute h-[28%] w-[28%] rounded-full bg-black/30 dark:bg-white/25" />
												)}
												{isCaptureTarget && (
													<span className="pointer-events-none absolute h-[70%] w-[70%] rounded-full border-[3px] border-yellow-400/90" />
												)}
												{piece !== "." && (
													<span
														className={`pointer-events-none text-[7vw] leading-none sm:text-4xl ${
															piece === piece.toUpperCase()
																? "board-piece-white"
																: "board-piece-black"
														}`}
														style={
															piece === piece.toUpperCase()
																? WHITE_PIECE_STYLE
																: BLACK_PIECE_STYLE
														}
													>
														{PIECE_SYMBOLS[piece]}
													</span>
												)}
											</button>
										);
									})
								)}
								<div aria-hidden="true" className="pointer-events-none absolute inset-0">
									<BoardAnnotations
										boardPx={boardPx}
										playerColor={isFlipped ? "black" : "white"}
										highlights={plyAnnotation.highlights ?? []}
										arrows={plyAnnotation.arrows ?? []}
									/>
								</div>
							</div>
						</div>
					</div>
				</main>

				<aside className="flex shrink-0 flex-col gap-2 rounded-xl border border-(--border) bg-(--bg-secondary) p-2 lg:w-80 lg:overflow-y-auto">
					<MoveNavigator
						currentMoveIndex={currentIndex}
						totalMoves={moves.length}
						isPlaying={isPlaying}
						onMoveChange={goToMove}
						onTogglePlay={() => setIsPlaying((value) => !value)}
						currentFen={currentFen}
						pgn={pgnForNavigator}
					/>

					<div className="flex min-h-32 max-h-64 flex-col overflow-hidden">
						<MoveList
							moves={moves}
							currentIndex={currentIndex}
							onSelectMove={goToMove}
						/>
					</div>

					<div className="flex flex-col gap-1.5 rounded-lg border border-(--border) bg-(--bg) p-2">
						<div className="flex items-center justify-between gap-2">
							<span className="text-[11px] font-bold uppercase tracking-wide text-(--text-secondary)">
								Move comment
							</span>
							<span className="truncate text-[10px] text-(--text-tertiary)">
								{plyLabel(currentIndex, moves)}
							</span>
						</div>
						{isOwner ? (
							<textarea
								value={plyAnnotation.comment ?? ""}
								onChange={(event) =>
									updatePlyAnnotation((previous) => ({
										...previous,
										comment: event.target.value,
									}))
								}
								aria-label={`Comment for ${plyLabel(currentIndex, moves)}`}
								rows={3}
								placeholder="Explain the idea behind this move…"
								className="w-full resize-y rounded-lg border border-(--border) bg-(--bg-secondary) p-2 text-xs focus:border-(--accent-primary)/60 focus:outline-none"
							/>
						) : (
							<p className="min-h-12 whitespace-pre-wrap text-xs text-(--text-secondary)">
								{plyAnnotation.comment?.trim() || "No comment for this position."}
							</p>
						)}
						<div className="flex items-center justify-between gap-2 text-[10px] text-(--text-tertiary)">
							<span>
								Right-click to highlight · right-drag to draw an arrow
								{(plyAnnotation.arrows?.length || plyAnnotation.highlights?.length) ? (
									<>
										{" "}
										· {plyAnnotation.arrows?.length ?? 0} arrows,{" "}
										{plyAnnotation.highlights?.length ?? 0} highlights
									</>
								) : null}
							</span>
							{(plyAnnotation.arrows?.length || plyAnnotation.highlights?.length) ? (
								<button
									type="button"
									onClick={() =>
										updatePlyAnnotation((previous) => ({
											...previous,
											arrows: [],
											highlights: [],
										}))
									}
									className="shrink-0 text-(--accent-primary) hover:underline"
								>
									Clear
								</button>
							) : null}
						</div>
					</div>

					<div className="flex flex-col gap-1.5 rounded-lg border border-(--border) bg-(--bg) p-2">
						<span className="flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide text-(--text-secondary)">
							<FileText size={11} /> Chapter notes
						</span>
						{isOwner ? (
							<textarea
								value={activeChapter?.notes ?? ""}
								onChange={(event) => handleNotesChange(event.target.value)}
								aria-label="Chapter notes"
								rows={3}
								placeholder="Notes for this chapter…"
								className="w-full resize-y rounded-lg border border-(--border) bg-(--bg-secondary) p-2 text-xs focus:border-(--accent-primary)/60 focus:outline-none"
							/>
						) : (
							<p className="min-h-12 whitespace-pre-wrap text-xs text-(--text-secondary)">
								{activeChapter?.notes?.trim() || "No chapter notes."}
							</p>
						)}
					</div>

					{!isOwner && (
						<div className="flex items-center gap-1.5 rounded-lg border border-(--border) bg-(--bg) p-2 text-[10px] text-(--text-tertiary)">
							<Lock size={12} className="shrink-0" aria-hidden="true" />
							Read-only view. Use Clone Study to copy this study into your account.
						</div>
					)}
				</aside>
			</div>
		</div>
	);
}
