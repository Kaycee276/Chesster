import { PIECE_SETS, type PieceSet, type PieceSetKey } from "../store/themeStore";

/**
 * Piece codes shown in a theme preview: a 2x2 mini board of
 * King, Queen, Knight and Pawn (white pieces, row by row).
 */
export const PREVIEW_PIECE_CODES = [
	["K", "Q"],
	["N", "P"],
] as const;

const DEFAULT_PIECE_SET_KEY: PieceSetKey = "standard";

const previewCache = new Map<PieceSetKey, string[][]>();

interface PiecePalette {
	whiteFill: string;
	whiteStroke: string;
	blackFill: string;
	blackStroke: string;
	accent: string;
}

const PIECE_PALETTES: Record<PieceSetKey, PiecePalette> = {
	standard: {
		whiteFill: "#f8fafc",
		whiteStroke: "#111827",
		blackFill: "#111827",
		blackStroke: "#f8fafc",
		accent: "#94a3b8",
	},
	neo: {
		whiteFill: "#e0f2fe",
		whiteStroke: "#0f172a",
		blackFill: "#0f172a",
		blackStroke: "#38bdf8",
		accent: "#38bdf8",
	},
	wood: {
		whiteFill: "#f5deb3",
		whiteStroke: "#5b2c06",
		blackFill: "#5b2c06",
		blackStroke: "#f5deb3",
		accent: "#a9743a",
	},
	pixel: {
		whiteFill: "#ffffff",
		whiteStroke: "#000000",
		blackFill: "#000000",
		blackStroke: "#ffffff",
		accent: "#22c55e",
	},
};

const PIECE_VECTORS: Record<string, string> = {
	K: '<path d="M28 5h8v9h9v8h-9v9h-8v-9h-9v-8h9z"/><path d="M15 35c5-8 29-8 34 0l3 18H12z"/><rect x="10" y="53" width="44" height="7" rx="2"/>',
	Q: '<circle cx="9" cy="18" r="4"/><circle cx="32" cy="10" r="4"/><circle cx="55" cy="18" r="4"/><path d="M12 45 8 22l12 10 8-18 8 18 12-10-4 23z"/><rect x="10" y="50" width="44" height="8" rx="2"/>',
	R: '<path d="M15 11h9v7h6v-7h4v7h6v-7h9v15l-6 5v15l6 8H15l6-8V31l-6-5z"/><rect x="10" y="54" width="44" height="6" rx="2"/>',
	B: '<circle cx="32" cy="12" r="5"/><path d="M32 18c12 8 15 20 4 28H28c-11-8-8-20 4-28z"/><path d="M32 27v10M27 32h10"/><rect x="12" y="49" width="40" height="9" rx="2"/>',
	N: '<path d="M18 52h34v-7H40c-1-10 7-16 2-27-2-6-8-9-13-9l-2 8-10 7 8 6-5 8 9 1 6-4 6 3c2 6-4 9-5 14z"/><rect x="10" y="54" width="44" height="6" rx="2"/>',
	P: '<circle cx="32" cy="18" r="9"/><path d="M24 27h16l-3 11h-10z"/><rect x="14" y="42" width="36" height="14" rx="4"/>',
};

/**
 * Resolves a piece set by key. Unknown or stale keys (for example a value
 * persisted by an older build) fall back to the standard set instead of throwing.
 */
export function getPieceSet(key: string): PieceSet {
	const match = PIECE_SETS.find((set) => set.key === key);
	if (match) return match;
	return PIECE_SETS.find((set) => set.key === DEFAULT_PIECE_SET_KEY) ?? PIECE_SETS[0];
}

/** Returns the glyph for a piece code in a set, or an empty string if the code is unknown. */
export function getPieceGlyph(key: string, code: string): string {
	return getPieceSet(key).pieces[code] ?? "";
}

/** Returns an inline SVG data URI for the selected piece theme, or an empty string for unknown codes. */
export function getPieceSvgDataUri(key: string, code: string): string {
	const shape = PIECE_VECTORS[code.toUpperCase()];
	if (!shape) return "";

	const set = getPieceSet(key);
	const palette = PIECE_PALETTES[set.key];
	const isWhite = code === code.toUpperCase();
	const fill = isWhite ? palette.whiteFill : palette.blackFill;
	const stroke = isWhite ? palette.whiteStroke : palette.blackStroke;
	const markup = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" data-piece="${code}" data-set="${set.key}"><g fill="${fill}" stroke="${stroke}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="32" cy="32" r="29" fill="${palette.accent}" opacity="0.12" stroke="none"/>${shape}</g></svg>`;
	return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(markup)}`;
}

const PIECE_NAMES: Record<string, string> = { k: "king", q: "queen", r: "rook", b: "bishop", n: "knight", p: "pawn" };

/** Accessible name for a piece code, e.g. "White knight" for "N". Empty for unknown codes. */
export function getPieceAltText(code: string): string {
	const name = PIECE_NAMES[code.toLowerCase()];
	if (!name) return "";
	return `${code === code.toUpperCase() ? "White" : "Black"} ${name}`;
}

/**
 * SVG asset URL for a piece in the given theme (Issue #891). Alias of
 * getPieceSvgDataUri so board renderers share one asset source.
 */
export function getPieceAssetUrl(key: string, code: string): string {
	return getPieceSvgDataUri(key, code);
}

/**
 * Returns the 2x2 preview glyphs for a piece set. Results are memoized per set,
 * so repeatedly rendering the theme picker does not rebuild the grid.
 */
export function getPreviewBoard(key: string): string[][] {
	const set = getPieceSet(key);
	const cached = previewCache.get(set.key);
	if (cached) return cached;

	const board = PREVIEW_PIECE_CODES.map((row) => row.map((code) => set.pieces[code] ?? ""));
	previewCache.set(set.key, board);
	return board;
}
