import { API_URL } from "./gameApi";

export const GAME_MODES = ["bullet", "blitz", "rapid", "tournament"] as const;
export type GameMode = (typeof GAME_MODES)[number];
export type GameResult = "win" | "loss" | "draw";

export interface RatingPoint {
	/** ISO timestamp of the rated game. */
	date: string;
	rating: number;
	gameCode?: string | null;
}

export interface RecordStats {
	games: number;
	wins: number;
	draws: number;
	losses: number;
}

export interface ModeStats extends RecordStats {
	rating: number | null;
	ratingHistory: RatingPoint[];
}

export interface RecentGame {
	gameCode: string;
	opponentAddress: string | null;
	opponentName: string | null;
	result: GameResult;
	mode: GameMode | null;
	/** "white" | "black" from the profile owner's perspective. */
	color: "white" | "black" | null;
	ratingChange: number | null;
	playedAt: string | null;
	/** Optional authoritative metadata or an inferred broad family. */
	openingName?: string | null;
	openingEco?: string | null;
	/** Omitted by the endpoint when it already selects only finished games. */
	status?: string | null;
}

export interface PlayerProfile {
	address: string;
	username: string | null;
	avatarUrl: string | null;
	rating: number | null;
	stats: RecordStats;
	modes: Partial<Record<GameMode, ModeStats>>;
	ratingHistory: RatingPoint[];
	recentGames: RecentGame[];
}

/** Thrown when the backend has no profile for the requested address. */
export class ProfileNotFoundError extends Error {
	constructor(address: string) {
		super(`No profile found for ${address}`);
		this.name = "ProfileNotFoundError";
	}
}

// ── Normalisation ─────────────────────────────────────────────────────────────
// The profile endpoint may return camelCase or the snake_case column names used
// elsewhere in the backend; normalise both into the PlayerProfile shape.

type Raw = Record<string, unknown>;

const isObject = (value: unknown): value is Raw =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function pick(raw: Raw, ...keys: string[]): unknown {
	for (const key of keys) {
		if (raw[key] !== undefined && raw[key] !== null) return raw[key];
	}
	return undefined;
}

function toNumber(value: unknown): number | null {
	const n = typeof value === "string" ? Number(value) : value;
	return typeof n === "number" && Number.isFinite(n) ? n : null;
}

function toCount(value: unknown): number {
	const n = toNumber(value);
	return n !== null && n > 0 ? Math.floor(n) : 0;
}

function toStringOrNull(value: unknown): string | null {
	return typeof value === "string" && value.length > 0 ? value : null;
}

function toMode(value: unknown): GameMode | null {
	const mode = typeof value === "string" ? value.trim().toLowerCase() : "";
	// Preset keys identify individual clocks; profile tabs group their families.
	switch (mode) {
		case "bullet2": return "bullet";
		case "blitz5": return "blitz";
		case "rapid15": return "rapid";
		default: return (GAME_MODES as readonly string[]).includes(mode) ? (mode as GameMode) : null;
	}
}

function toResult(value: unknown): GameResult | null {
	const result = typeof value === "string" ? value.toLowerCase() : "";
	if (result === "win" || result === "won" || result === "w") return "win";
	if (result === "loss" || result === "lost" || result === "l") return "loss";
	if (result === "draw" || result === "d") return "draw";
	return null;
}

function normalizeRecord(raw: Raw): RecordStats {
	const wins = toCount(pick(raw, "wins"));
	const draws = toCount(pick(raw, "draws"));
	const losses = toCount(pick(raw, "losses"));
	const games = toCount(pick(raw, "games", "totalGames", "total_games", "gamesPlayed", "games_played"));
	return { wins, draws, losses, games: Math.max(games, wins + draws + losses) };
}

function normalizeHistory(value: unknown): RatingPoint[] {
	if (!Array.isArray(value)) return [];
	const points: RatingPoint[] = [];
	for (const entry of value) {
		if (!isObject(entry)) continue;
		const rating = toNumber(pick(entry, "rating", "elo", "elo_rating", "ratingAfter", "rating_after"));
		const date = toStringOrNull(pick(entry, "date", "playedAt", "played_at", "created_at", "createdAt"));
		if (rating === null || date === null || Number.isNaN(Date.parse(date))) continue;
		points.push({
			rating,
			date,
			gameCode: toStringOrNull(pick(entry, "gameCode", "game_code")),
		});
	}
	return points.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
}

function normalizeRecentGame(raw: Raw): RecentGame | null {
	const gameCode = toStringOrNull(pick(raw, "gameCode", "game_code"));
	const result = toResult(pick(raw, "result", "outcome"));
	if (!gameCode || !result) return null;
	const rawStatus = pick(raw, "status");
	const status = typeof rawStatus === "string" ? rawStatus.toLowerCase() : undefined;
	if (rawStatus !== undefined && status !== "finished" && status !== "completed") return null;
	const openingName = toStringOrNull(pick(raw, "openingName", "opening_name"))?.trim();
	const rawEco = toStringOrNull(pick(raw, "openingEco", "opening_eco", "eco"))?.trim().toUpperCase();
	const openingEco = rawEco && /^[A-E][0-9]{2}$/.test(rawEco) ? rawEco : null;

	const color = pick(raw, "color", "playerColor", "player_color");
	return {
		gameCode,
		result,
		...(openingName ? { openingName } : {}),
		...(openingEco ? { openingEco } : {}),
		...(status ? { status } : {}),
		opponentAddress: toStringOrNull(pick(raw, "opponentAddress", "opponent_address", "opponent")),
		opponentName: toStringOrNull(pick(raw, "opponentName", "opponent_name", "opponentUsername", "opponent_username")),
		mode: toMode(pick(raw, "mode", "gameMode", "game_mode", "timeControl", "time_control_preset")),
		color: color === "white" || color === "black" ? color : null,
		ratingChange: toNumber(pick(raw, "ratingChange", "rating_change", "eloChange", "elo_change")),
		playedAt: toStringOrNull(pick(raw, "playedAt", "played_at", "endedAt", "ended_at", "created_at", "createdAt")),
	};
}

/**
 * Converts an API payload into a PlayerProfile, tolerating missing sections
 * and either camelCase or snake_case keys.
 */
export function normalizeProfile(raw: unknown, fallbackAddress: string): PlayerProfile {
	const data = isObject(raw) ? raw : {};
	const stats = pick(data, "stats", "record");

	const modes: Partial<Record<GameMode, ModeStats>> = {};
	const rawModes = pick(data, "modes", "modeStats", "mode_stats");
	if (isObject(rawModes)) {
		for (const mode of GAME_MODES) {
			const entry = rawModes[mode];
			if (!isObject(entry)) continue;
			modes[mode] = {
				...normalizeRecord(entry),
				rating: toNumber(pick(entry, "rating", "elo", "elo_rating")),
				ratingHistory: normalizeHistory(pick(entry, "ratingHistory", "rating_history", "history")),
			};
		}
	}

	const rawGames = pick(data, "recentGames", "recent_games", "recentMatches", "recent_matches", "matches");
	const recentGames = Array.isArray(rawGames)
		? rawGames.flatMap((g) => {
				const game = isObject(g) ? normalizeRecentGame(g) : null;
				return game ? [game] : [];
			})
		: [];

	return {
		address: toStringOrNull(pick(data, "address", "walletAddress", "wallet_address")) ?? fallbackAddress,
		username: toStringOrNull(pick(data, "username", "displayName", "display_name")),
		avatarUrl: toStringOrNull(pick(data, "avatarUrl", "avatar_url")),
		rating: toNumber(pick(data, "rating", "elo", "eloRating", "elo_rating")),
		stats: normalizeRecord(isObject(stats) ? stats : data),
		modes,
		ratingHistory: normalizeHistory(pick(data, "ratingHistory", "rating_history")),
		recentGames,
	};
}

/**
 * Fetches a player's public profile from `GET /api/users/:address/profile`.
 * @throws ProfileNotFoundError when the address has no profile.
 */
export async function fetchPlayerProfile(address: string, signal?: AbortSignal): Promise<PlayerProfile> {
	const res = await fetch(`${API_URL}/users/${encodeURIComponent(address)}/profile`, { signal });
	if (res.status === 404) throw new ProfileNotFoundError(address);

	let json: { success?: boolean; data?: unknown; error?: string } | null = null;
	try {
		json = await res.json();
	} catch {
		// Non-JSON body; handled below.
	}

	if (!res.ok || !json || json.success === false) {
		throw new Error(json?.error || `Failed to load profile (HTTP ${res.status})`);
	}

	return normalizeProfile(json.data ?? json, address);
}

// ── Head-to-head rivalry ─────────────────────────────────────────────────────

export interface HeadToHeadMatch {
	gameCode: string;
	playedAt: string | null;
	/** Result from playerA's perspective. */
	result: GameResult;
	color: "white" | "black";
	wagerAmount: number;
	moveCount: number;
}

export interface HeadToHeadSummary {
	playerA: string;
	playerB: string;
	totalGames: number;
	playerAWins: number;
	playerBWins: number;
	draws: number;
	netWagerDeltaPlayerA: number;
	averageMoveCount: number;
	currentStreak: { player: string | null; count: number };
	recentMatches: HeadToHeadMatch[];
}

function normalizeHeadToHeadMatch(raw: Raw, playerA: string): HeadToHeadMatch | null {
	const gameCode = toStringOrNull(pick(raw, "game_code", "gameCode"));
	if (!gameCode) return null;

	const white = toStringOrNull(pick(raw, "player_white_address", "playerWhiteAddress")) ?? "";
	const color: "white" | "black" = white === playerA ? "white" : "black";
	const rawWinner = pick(raw, "winner", "result");
	const winner = typeof rawWinner === "string" ? rawWinner.trim().toLowerCase() : "";
	const isDraw = Boolean(pick(raw, "is_draw", "isDraw")) || winner === "draw";

	let result: GameResult = "draw";
	if (!isDraw) {
		if (winner === color || winner === playerA.toLowerCase()) result = "win";
		else if (winner) result = "loss";
	}

	return {
		gameCode,
		playedAt: toStringOrNull(
			pick(raw, "ended_at", "endedAt", "created_at", "createdAt", "playedAt", "played_at"),
		),
		result,
		color,
		wagerAmount: toNumber(pick(raw, "wager_amount", "wagerAmount")) ?? 0,
		moveCount: toCount(pick(raw, "move_count", "moveCount")),
	};
}

/**
 * Fetches the oriented head-to-head record for two players from
 * `GET /api/games/h2h`. Counts are from `playerA`'s perspective.
 */
export async function fetchHeadToHead(
	playerA: string,
	playerB: string,
	limit = 5,
	signal?: AbortSignal,
): Promise<HeadToHeadSummary> {
	const query = new URLSearchParams({ playerA, playerB, limit: String(limit) });
	const res = await fetch(`${API_URL}/games/h2h?${query}`, { signal });

	let json: { success?: boolean; data?: unknown; error?: string } | null = null;
	try {
		json = await res.json();
	} catch {
		// Non-JSON body; handled below.
	}
	if (!res.ok || !json || json.success === false) {
		throw new Error(json?.error || `Failed to load head-to-head stats (HTTP ${res.status})`);
	}

	const data = isObject(json.data) ? json.data : {};
	const rawMatches = pick(data, "recentMatches", "recent_matches", "matches");
	const recentMatches = Array.isArray(rawMatches)
		? rawMatches.flatMap((entry) => {
				if (!isObject(entry)) return [];
				const match = normalizeHeadToHeadMatch(entry, playerA);
				return match ? [match] : [];
			})
		: [];

	const fallbackWins = recentMatches.filter((match) => match.result === "win").length;
	const fallbackLosses = recentMatches.filter((match) => match.result === "loss").length;
	const fallbackDraws = recentMatches.filter((match) => match.result === "draw").length;
	const rawStreak = isObject(pick(data, "currentStreak", "current_streak"))
		? (pick(data, "currentStreak", "current_streak") as Raw)
		: {};

	return {
		playerA: toStringOrNull(pick(data, "playerA", "player_a")) ?? playerA,
		playerB: toStringOrNull(pick(data, "playerB", "player_b")) ?? playerB,
		totalGames: toCount(pick(data, "totalGames", "total_games")) || recentMatches.length,
		playerAWins: toCount(pick(data, "playerAWins", "player_a_wins")) || fallbackWins,
		playerBWins: toCount(pick(data, "playerBWins", "player_b_wins")) || fallbackLosses,
		draws: toCount(pick(data, "draws")) || fallbackDraws,
		netWagerDeltaPlayerA:
			toNumber(pick(data, "netWagerDeltaPlayerA", "net_wager_delta_player_a")) ?? 0,
		averageMoveCount: toNumber(pick(data, "averageMoveCount", "average_move_count")) ?? 0,
		currentStreak: {
			player: toStringOrNull(pick(rawStreak, "player")),
			count: toCount(pick(rawStreak, "count")),
		},
		recentMatches,
	};
}

// ── Achievements ─────────────────────────────────────────────────────────────

export type AchievementTier = "bronze" | "silver" | "gold" | "platinum";

export interface Achievement {
	key: string;
	title: string;
	description: string;
	category: string;
	tier: AchievementTier;
	xpReward: number;
	unlocked: boolean;
	unlockedAt: string | null;
}

export interface PlayerAchievements {
	walletAddress: string;
	achievements: Achievement[];
	unlockedCount: number;
	totalCount: number;
	completionPercentage: number;
}

const ACHIEVEMENT_TIERS: AchievementTier[] = ["bronze", "silver", "gold", "platinum"];

function toAchievementTier(value: unknown): AchievementTier {
	const tier = typeof value === "string" ? value.trim().toLowerCase() : "";
	return (ACHIEVEMENT_TIERS as string[]).includes(tier) ? (tier as AchievementTier) : "bronze";
}

/**
 * Combines the global achievement catalog with a player's unlocked rows so the
 * profile shelf can render both unlocked and locked milestones.
 */
export async function fetchPlayerAchievements(
	address: string,
	signal?: AbortSignal,
): Promise<PlayerAchievements> {
	const [catalogRes, unlockedRes] = await Promise.all([
		fetch(`${API_URL}/achievements`, { signal }),
		fetch(`${API_URL}/users/${encodeURIComponent(address)}/achievements`, { signal }),
	]);

	const readResponse = async (res: Response, label: string) => {
		let json: { success?: boolean; data?: unknown; error?: string } | null = null;
		try {
			json = await res.json();
		} catch {
			// Non-JSON body; handled below.
		}
		if (!res.ok || !json || json.success === false) {
			throw new Error(json?.error || `Failed to load ${label} (HTTP ${res.status})`);
		}
		return json;
	};

	const [catalogJson, unlockedJson] = await Promise.all([
		readResponse(catalogRes, "achievement catalog"),
		readResponse(unlockedRes, "player achievements"),
	]);

	const rawCatalog = Array.isArray(catalogJson.data)
		? catalogJson.data
		: isObject(catalogJson.data) && Array.isArray(catalogJson.data.achievements)
			? catalogJson.data.achievements
			: [];
	const unlockedData = isObject(unlockedJson.data) ? unlockedJson.data : {};
	const rawUnlocked = Array.isArray(unlockedData.unlocked)
		? unlockedData.unlocked
		: Array.isArray((unlockedJson as { unlocked?: unknown }).unlocked)
			? (unlockedJson as { unlocked: unknown[] }).unlocked
			: [];

	const unlockedByKey = new Map<string, Raw>();
	for (const entry of rawUnlocked) {
		if (!isObject(entry)) continue;
		const key = toStringOrNull(pick(entry, "achievement_key", "key", "achievementKey"));
		if (key) unlockedByKey.set(key, entry);
	}

	const achievements: Achievement[] = [];
	const seen = new Set<string>();

	const buildAchievement = (raw: Raw, unlockedRow?: Raw): Achievement | null => {
		const key = toStringOrNull(pick(raw, "key", "achievement_key", "achievementKey"));
		if (!key) return null;
		return {
			key,
			title: toStringOrNull(pick(raw, "title", "name")) ?? toStringOrNull(unlockedRow ? pick(unlockedRow, "title") : null) ?? key,
			description: toStringOrNull(pick(raw, "description")) ?? "",
			category: (
				toStringOrNull(pick(raw, "category")) ??
				toStringOrNull(unlockedRow ? pick(unlockedRow, "category") : null) ??
				"general"
			).toLowerCase(),
			tier: toAchievementTier(pick(raw, "tier") ?? (unlockedRow ? pick(unlockedRow, "tier") : undefined)),
			xpReward:
				toCount(pick(raw, "xpReward", "xp_reward")) ||
				toCount(unlockedRow ? pick(unlockedRow, "xp_reward", "xpReward") : 0),
			unlocked: Boolean(unlockedRow),
			unlockedAt: unlockedRow
				? toStringOrNull(pick(unlockedRow, "unlocked_at", "unlockedAt"))
				: null,
		};
	};

	for (const entry of rawCatalog) {
		if (!isObject(entry)) continue;
		const key = toStringOrNull(pick(entry, "key", "achievement_key", "achievementKey"));
		if (!key || seen.has(key)) continue;
		const unlockedRow = unlockedByKey.get(key);
		const achievement = buildAchievement(entry, unlockedRow);
		if (!achievement) continue;
		seen.add(key);
		achievements.push(achievement);
	}

	for (const [key, unlockedRow] of unlockedByKey) {
		if (seen.has(key)) continue;
		const achievement = buildAchievement({ ...unlockedRow, key }, unlockedRow);
		if (!achievement) continue;
		seen.add(key);
		achievements.push(achievement);
	}

	const unlockedCount = achievements.filter((achievement) => achievement.unlocked).length;
	const totalCount = achievements.length;
	const providedCompletion = toNumber(
		pick(unlockedData, "completionPercentage", "completion_percentage"),
	);

	return {
		walletAddress:
			toStringOrNull(pick(unlockedData, "walletAddress", "wallet_address")) ?? address,
		achievements,
		unlockedCount,
		totalCount,
		completionPercentage:
			providedCompletion !== null
				? providedCompletion
				: totalCount > 0
					? Math.round((unlockedCount / totalCount) * 1000) / 10
					: 0,
	};
}
