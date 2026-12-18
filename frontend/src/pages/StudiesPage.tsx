import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
	ArrowLeft,
	BookOpen,
	Eye,
	FileUp,
	Globe,
	Loader2,
	Lock,
	Plus,
	Search,
	Tag,
	Upload,
	X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useToastStore } from "../store/toastStore";
import { useWalletStore } from "../store/walletStore";
import { truncateWallet } from "../utils/truncateWallet";
import {
	createStudy,
	importPgn,
	listStudies,
	type Study,
	type StudyVisibility,
} from "../api/studyApi";

const VISIBILITY_META: Record<
	StudyVisibility,
	{ label: string; className: string; icon: LucideIcon }
> = {
	public: {
		label: "Public",
		className: "border-emerald-500/40 bg-emerald-500/10 text-emerald-400",
		icon: Globe,
	},
	unlisted: {
		label: "Unlisted",
		className: "border-amber-500/40 bg-amber-500/10 text-amber-400",
		icon: Eye,
	},
	private: {
		label: "Private",
		className: "border-red-500/40 bg-red-500/10 text-red-400",
		icon: Lock,
	},
};

function VisibilityBadge({ visibility }: { visibility: StudyVisibility }) {
	const meta = VISIBILITY_META[visibility] ?? VISIBILITY_META.private;
	const Icon = meta.icon;
	return (
		<span
			className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${meta.className}`}
		>
			<Icon size={10} aria-hidden="true" />
			{meta.label}
		</span>
	);
}

function formatUpdated(iso?: string): string {
	if (!iso) return "";
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return "";
	return date.toLocaleDateString(undefined, {
		month: "short",
		day: "numeric",
		year: "numeric",
	});
}

function suggestTitleFromPgn(pgn: string): string {
	const event = pgn.match(/\[Event\s+"([^"]+)"\]/i)?.[1]?.trim();
	if (event && event !== "?") return event.slice(0, 120);
	const white = pgn.match(/\[White\s+"([^"]+)"\]/i)?.[1]?.trim();
	const black = pgn.match(/\[Black\s+"([^"]+)"\]/i)?.[1]?.trim();
	if (white && black) return `${white} vs ${black}`.slice(0, 120);
	return "";
}

interface StudyFormModalProps {
	initialMode: "create" | "import";
	onClose: () => void;
	onCreated: (study: Study) => void;
}

function StudyFormModal({ initialMode, onClose, onCreated }: StudyFormModalProps) {
	const addToast = useToastStore((state) => state.addToast);
	const [mode, setMode] = useState<"create" | "import">(initialMode);
	const [title, setTitle] = useState("");
	const [description, setDescription] = useState("");
	const [visibility, setVisibility] = useState<StudyVisibility>("private");
	const [tagsInput, setTagsInput] = useState("");
	const [pgn, setPgn] = useState("");
	const [submitting, setSubmitting] = useState(false);
	const fileInputRef = useRef<HTMLInputElement>(null);

	const handleFile = async (file: File) => {
		try {
			const text = await file.text();
			setPgn(text);
			if (!title.trim()) {
				const suggested = suggestTitleFromPgn(text);
				if (suggested) setTitle(suggested);
			}
		} catch {
			addToast(`Could not read ${file.name}`, "error");
		}
	};

	const handleSubmit = async (event: React.FormEvent) => {
		event.preventDefault();
		const trimmedTitle = title.trim();
		if (!trimmedTitle) {
			addToast("Study title is required", "error");
			return;
		}
		if (mode === "import" && !pgn.trim()) {
			addToast("Paste or upload a PGN file to import", "error");
			return;
		}

		const tags = tagsInput
			.split(",")
			.map((tag) => tag.trim())
			.filter(Boolean)
			.slice(0, 10);

		setSubmitting(true);
		try {
			const study = await createStudy({
				title: trimmedTitle,
				description: description.trim(),
				visibility,
				tags,
			});
			if (mode === "import") {
				const imported = await importPgn(study.id, pgn);
				addToast(`Imported ${imported.length} chapter${imported.length === 1 ? "" : "s"}`, "success");
			} else {
				addToast("Study created", "success");
			}
			onCreated(study);
		} catch (err) {
			addToast(err instanceof Error ? err.message : "Failed to create study", "error");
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
				aria-labelledby="study-modal-title"
				className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-(--border) bg-(--bg) shadow-2xl"
				onClick={(event) => event.stopPropagation()}
			>
				<div className="flex items-center justify-between border-b border-(--border) px-4 py-3">
					<h2 id="study-modal-title" className="text-sm font-bold uppercase tracking-wide">
						{mode === "create" ? "New Study" : "Import PGN"}
					</h2>
					<button
						type="button"
						onClick={onClose}
						aria-label="Close study dialog"
						className="rounded-lg p-1 text-(--text-tertiary) transition-colors hover:bg-(--bg-secondary) hover:text-(--text)"
					>
						<X size={18} />
					</button>
				</div>

				<div className="flex gap-2 border-b border-(--border) px-4 py-2">
					<button
						type="button"
						onClick={() => setMode("create")}
						aria-pressed={mode === "create"}
						className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
							mode === "create"
								? "bg-(--accent-primary) text-white"
								: "bg-(--bg-secondary) text-(--text-secondary) hover:text-(--text)"
						}`}
					>
						Start fresh
					</button>
					<button
						type="button"
						onClick={() => setMode("import")}
						aria-pressed={mode === "import"}
						className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
							mode === "import"
								? "bg-(--accent-primary) text-white"
								: "bg-(--bg-secondary) text-(--text-secondary) hover:text-(--text)"
						}`}
					>
						Bulk import PGN
					</button>
				</div>

				<form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-4 flex flex-col gap-3">
					<label className="flex flex-col gap-1 text-xs font-semibold text-(--text-secondary)">
						Title
						<input
							value={title}
							onChange={(event) => setTitle(event.target.value)}
							maxLength={120}
							placeholder="e.g. Sicilian Najdorf Repertoire"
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
							placeholder="What will players learn from this study?"
							className="resize-none rounded-lg border border-(--border) bg-(--bg-secondary) px-3 py-2 text-sm font-normal text-(--text) focus:border-(--accent-primary)/60 focus:outline-none"
						/>
					</label>

					<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
								placeholder="opening, tactics, endgame"
								className="rounded-lg border border-(--border) bg-(--bg-secondary) px-3 py-2 text-sm font-normal text-(--text) focus:border-(--accent-primary)/60 focus:outline-none"
							/>
						</label>
					</div>

					{mode === "import" && (
						<div className="flex flex-col gap-2">
							<div className="flex items-center justify-between">
								<span className="text-xs font-semibold text-(--text-secondary)">
									PGN games (one or many)
								</span>
								<button
									type="button"
									onClick={() => fileInputRef.current?.click()}
									className="flex items-center gap-1 rounded-lg border border-(--border) bg-(--bg-secondary) px-2.5 py-1 text-[11px] font-semibold text-(--text-secondary) transition-colors hover:border-(--accent-primary)/60 hover:text-(--text)"
								>
									<Upload size={12} /> Choose file
								</button>
								<input
									ref={fileInputRef}
									type="file"
									accept=".pgn,text/plain"
									className="sr-only"
									onChange={(event) => {
										const file = event.target.files?.[0];
										if (file) void handleFile(file);
										event.target.value = "";
									}}
								/>
							</div>
							<textarea
								value={pgn}
								onChange={(event) => setPgn(event.target.value)}
								rows={7}
								placeholder={'[Event "Game 1"]\n\n1. e4 e5 2. Nf3 Nc6 ...'}
								className="w-full resize-y rounded-lg border border-(--border) bg-(--bg-secondary) p-2 font-mono text-xs text-(--text) focus:border-(--accent-primary)/60 focus:outline-none"
							/>
							<p className="text-[10px] text-(--text-tertiary)">
								Each game becomes a chapter. Up to 32 chapters and 256 KB per import.
							</p>
						</div>
					)}

					<div className="mt-1 flex items-center justify-end gap-2">
						<button
							type="button"
							onClick={onClose}
							className="rounded-lg border border-(--border) px-3 py-2 text-xs font-semibold text-(--text-secondary) transition-colors hover:text-(--text)"
						>
							Cancel
						</button>
						<button
							type="submit"
							disabled={submitting}
							className="flex items-center gap-1.5 rounded-lg bg-(--accent-primary) px-4 py-2 text-xs font-bold text-white transition-colors hover:bg-(--accent-dark) disabled:cursor-not-allowed disabled:opacity-50"
						>
							{submitting && <Loader2 size={13} className="animate-spin" />}
							{mode === "create" ? "Create Study" : "Import Study"}
						</button>
					</div>
				</form>
			</div>
		</div>
	);
}

export default function StudiesPage() {
	const navigate = useNavigate();
	const addToast = useToastStore((state) => state.addToast);
	const { address, isConnected } = useWalletStore();

	const [studies, setStudies] = useState<Study[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [search, setSearch] = useState("");
	const [activeTag, setActiveTag] = useState<string | null>(null);
	const [showMine, setShowMine] = useState(false);
	const [modalMode, setModalMode] = useState<"create" | "import" | null>(null);

	const loadStudies = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const rows = await listStudies({
				owner: showMine && isConnected && address ? address : undefined,
				limit: 50,
			});
			setStudies(rows || []);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to load studies");
		} finally {
			setLoading(false);
		}
	}, [showMine, isConnected, address]);

	useEffect(() => {
		let active = true;
		queueMicrotask(() => {
			if (active) void loadStudies();
		});
		return () => {
			active = false;
		};
	}, [loadStudies]);

	const availableTags = useMemo(() => {
		const tags = new Set<string>();
		for (const study of studies) {
			for (const tag of study.tags || []) tags.add(tag);
		}
		return Array.from(tags).sort((a, b) => a.localeCompare(b));
	}, [studies]);

	const visibleStudies = useMemo(() => {
		const query = search.trim().toLowerCase();
		return studies.filter((study) => {
			if (showMine && isConnected && address && study.owner_wallet !== address) return false;
			if (
				activeTag &&
				!(study.tags || []).some((tag) => tag.toLowerCase() === activeTag.toLowerCase())
			) {
				return false;
			}
			if (!query) return true;
			return [study.title, study.description, study.owner_wallet, ...(study.tags || [])].some(
				(value) => (value || "").toLowerCase().includes(query),
			);
		});
	}, [studies, search, activeTag, showMine, isConnected, address]);

	const openModal = (mode: "create" | "import") => {
		if (!isConnected || !address) {
			addToast("Connect your wallet to create studies", "info");
			return;
		}
		setModalMode(mode);
	};

	return (
		<div className="min-h-dvh bg-(--bg) p-3 sm:p-6">
			<div className="mx-auto flex w-full max-w-6xl flex-col gap-5">
				<header className="flex flex-col gap-3 rounded-2xl border border-(--border) bg-(--bg-secondary) p-4 sm:flex-row sm:items-center sm:justify-between">
					<div className="flex items-center gap-3">
						<Link
							to="/"
							className="flex items-center gap-1.5 text-xs font-semibold text-(--text-secondary) transition-colors hover:text-(--text)"
						>
							<ArrowLeft size={14} /> Lobby
						</Link>
						<div className="flex items-center gap-2">
							<BookOpen size={20} className="text-(--accent-primary)" aria-hidden="true" />
							<div>
								<h1 className="text-base font-bold sm:text-lg">Chess Studies</h1>
								<p className="text-[11px] text-(--text-tertiary)">
									Repertoire notebooks, annotated games, and shared lessons
								</p>
							</div>
						</div>
					</div>
					<div className="flex items-center gap-2">
						<button
							type="button"
							onClick={() => openModal("import")}
							className="flex items-center gap-1.5 rounded-lg border border-(--border) bg-(--bg) px-3 py-2 text-xs font-semibold transition-colors hover:border-(--accent-primary)/60"
						>
							<FileUp size={14} /> Import PGN
						</button>
						<button
							type="button"
							onClick={() => openModal("create")}
							className="flex items-center gap-1.5 rounded-lg bg-(--accent-primary) px-3 py-2 text-xs font-bold text-white transition-colors hover:bg-(--accent-dark)"
						>
							<Plus size={14} /> New Study
						</button>
					</div>
				</header>

				<div className="flex flex-col gap-2 rounded-xl border border-(--border) bg-(--bg-secondary) p-3 sm:flex-row sm:items-center">
					<label className="relative flex-1">
						<Search
							size={14}
							className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-(--text-tertiary)"
							aria-hidden="true"
						/>
						<input
							value={search}
							onChange={(event) => setSearch(event.target.value)}
							placeholder="Search studies by title, description, or tag"
							aria-label="Search studies"
							className="w-full rounded-lg border border-(--border) bg-(--bg) py-2 pl-8 pr-3 text-xs focus:border-(--accent-primary)/60 focus:outline-none"
						/>
					</label>
					<label className="flex items-center gap-2 text-xs text-(--text-secondary)">
						<Tag size={13} aria-hidden="true" />
						<select
							value={activeTag ?? ""}
							onChange={(event) => setActiveTag(event.target.value || null)}
							aria-label="Filter by tag"
							className="rounded-lg border border-(--border) bg-(--bg) px-2.5 py-2 text-xs focus:border-(--accent-primary)/60 focus:outline-none"
						>
							<option value="">All tags</option>
							{availableTags.map((tag) => (
								<option key={tag} value={tag}>
									{tag}
								</option>
							))}
						</select>
					</label>
					<button
						type="button"
						onClick={() => setShowMine((value) => !value)}
						disabled={!isConnected || !address}
						aria-pressed={showMine}
						title={isConnected ? "Show only studies you own" : "Connect your wallet to view your studies"}
						className={`rounded-lg border px-3 py-2 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
							showMine
								? "border-(--accent-primary) bg-(--accent-primary)/15 text-(--accent-primary)"
								: "border-(--border) bg-(--bg) text-(--text-secondary) hover:text-(--text)"
						}`}
					>
						My Studies
					</button>
				</div>

				{loading ? (
					<div className="flex items-center justify-center gap-2 rounded-2xl border border-(--border) bg-(--bg-secondary) p-10 text-xs text-(--text-secondary)">
						<Loader2 size={16} className="animate-spin" /> Loading studies…
					</div>
				) : error ? (
					<div className="flex flex-col items-center gap-3 rounded-2xl border border-red-500/30 bg-red-500/5 p-8 text-center">
						<p className="text-sm text-red-400">{error}</p>
						<button
							type="button"
							onClick={() => void loadStudies()}
							className="rounded-lg border border-(--border) px-3 py-1.5 text-xs font-semibold hover:border-(--accent-primary)/60"
						>
							Try again
						</button>
					</div>
				) : visibleStudies.length === 0 ? (
					<div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-(--border) bg-(--bg-secondary) p-10 text-center">
						<BookOpen size={28} className="text-(--text-tertiary)" aria-hidden="true" />
						<div>
							<p className="text-sm font-semibold">
								{showMine ? "You have not created any studies yet" : "No studies found"}
							</p>
							<p className="mt-1 text-xs text-(--text-tertiary)">
								{search || activeTag
									? "Try clearing your search or tag filter."
									: "Create a repertoire notebook or import a PGN collection to get started."}
							</p>
						</div>
						<button
							type="button"
							onClick={() => openModal("create")}
							className="flex items-center gap-1.5 rounded-lg bg-(--accent-primary) px-3 py-2 text-xs font-bold text-white transition-colors hover:bg-(--accent-dark)"
						>
							<Plus size={14} /> New Study
						</button>
					</div>
				) : (
					<div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
						{visibleStudies.map((study) => (
							<article
								key={study.id}
								className="group relative flex flex-col gap-3 rounded-2xl border border-(--border) bg-(--bg-secondary) p-4 transition-colors hover:border-(--accent-primary)/60"
							>
								<div className="flex items-start justify-between gap-2">
									<h2 className="line-clamp-2 text-sm font-bold group-hover:text-(--accent-primary)">
										<Link
											to={`/studies/${study.id}`}
											className="after:absolute after:inset-0 focus:outline-none focus-visible:after:rounded-2xl focus-visible:after:ring-2 focus-visible:after:ring-(--accent-primary)"
										>
											{study.title}
										</Link>
									</h2>
									<VisibilityBadge visibility={study.visibility} />
								</div>
								<p className="line-clamp-2 min-h-[2.5rem] text-xs text-(--text-secondary)">
									{study.description || "No description provided."}
								</p>
								<div className="flex flex-wrap gap-1.5">
									{(study.tags || []).slice(0, 5).map((tag) => (
										<button
											key={tag}
											type="button"
											onClick={(event) => {
												event.stopPropagation();
												setActiveTag(tag);
											}}
											className="relative z-10 rounded-full border border-(--border) bg-(--bg) px-2 py-0.5 text-[10px] text-(--text-secondary) transition-colors hover:border-(--accent-primary)/60 hover:text-(--text)"
										>
											#{tag}
										</button>
									))}
								</div>
								<div className="mt-auto flex items-center justify-between border-t border-(--border) pt-2 text-[10px] text-(--text-tertiary)">
									<span className="font-mono">{truncateWallet(study.owner_wallet, 4)}</span>
									<span>Updated {formatUpdated(study.updated_at)}</span>
								</div>
							</article>
						))}
					</div>
				)}
			</div>

			{modalMode && (
				<StudyFormModal
					initialMode={modalMode}
					onClose={() => setModalMode(null)}
					onCreated={(study) => {
						setModalMode(null);
						navigate(`/studies/${study.id}`);
					}}
				/>
			)}
		</div>
	);
}
