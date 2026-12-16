const crypto = require("crypto");
const supabase = require("../config/supabase");

function utcDateKey(date = new Date()) {
	return date.toISOString().slice(0, 10);
}

function dailyPuzzleIndex(dateKey, puzzleCount) {
	if (!Number.isInteger(puzzleCount) || puzzleCount <= 0) return -1;
	const hash = crypto.createHash("sha256").update(dateKey).digest();
	return hash.readUInt32BE(0) % puzzleCount;
}

const THEMES_CACHE_TTL_MS = 5 * 60 * 1000;

class PuzzleModel {
  constructor() {
    this._themesCache = null;
    this._themesCachedAt = 0;
  }

  async getAdaptivePuzzle(targetRating, range = 100, excludeId, filters = {}) {
    const lowerRating = filters.minRating !== undefined ? filters.minRating : targetRating - range;
    const upperRating = filters.maxRating !== undefined ? filters.maxRating : targetRating + range;
    const themes = Array.isArray(filters.themes) ? filters.themes : [];
    const excludeSet = new Set([
      ...(excludeId ? [excludeId] : []),
      ...(Array.isArray(filters.excludeIds) ? filters.excludeIds : []),
    ]);

    let query = supabase.from("puzzles")
      .select("id, fen, side_to_move, rating, theme_tags, solution_moves")
      .eq("is_active", true)
      .gte("rating", lowerRating)
      .lte("rating", upperRating);
    if (excludeId && excludeSet.size === 1) query = query.neq("id", excludeId);
    if (themes.length > 0 && typeof query.overlaps === "function") {
      query = query.overlaps("theme_tags", themes);
    }
    const { data, error } = await query.order("id", { ascending: true });
    if (error) throw error;
    const filtered = (data || []).filter((p) => !excludeSet.has(p.id));
    if (filtered.length) return filtered[Math.floor(Math.random() * filtered.length)];
    // Sparse catalogs can have no puzzle in the requested window. Pick the
    // nearest available rating so the initial rating and later updates work.
    let fallback = supabase.from("puzzles")
      .select("id, fen, side_to_move, rating, theme_tags, solution_moves")
      .eq("is_active", true);
    if (excludeId && excludeSet.size === 1) fallback = fallback.neq("id", excludeId);
    if (themes.length > 0 && typeof fallback.overlaps === "function") {
      fallback = fallback.overlaps("theme_tags", themes);
    }
    const nearest = await fallback.order("rating", { ascending: true });
    if (nearest.error) throw nearest.error;
    const nearestFiltered = (nearest.data || []).filter((p) => !excludeSet.has(p.id));
    if (!nearestFiltered.length) return null;
    return nearestFiltered.reduce((best, puzzle) =>
      Math.abs(puzzle.rating - targetRating) < Math.abs(best.rating - targetRating) ? puzzle : best);
  }

  async getThemes() {
    const now = Date.now();
    if (this._themesCache && now - this._themesCachedAt < THEMES_CACHE_TTL_MS) {
      return this._themesCache;
    }
    const { data, error } = await supabase
      .from("puzzles")
      .select("theme_tags")
      .eq("is_active", true);
    if (error) throw error;

    const counts = new Map();
    for (const row of data || []) {
      const tags = Array.isArray(row.theme_tags) ? row.theme_tags : [];
      for (const tag of tags) {
        counts.set(tag, (counts.get(tag) || 0) + 1);
      }
    }
    const result = Array.from(counts.entries())
      .map(([theme, count]) => ({ theme, count }))
      .sort((a, b) => b.count - a.count || a.theme.localeCompare(b.theme));
    this._themesCache = result;
    this._themesCachedAt = now;
    return result;
  }

	async getDailyPuzzle(date = new Date()) {
		const dateKey = utcDateKey(date);
		const { count, error: countError } = await supabase
			.from("puzzles")
			.select("id", { count: "exact", head: true })
			.eq("is_active", true);

		if (countError) throw countError;
		if (!count) return null;

		const index = dailyPuzzleIndex(dateKey, count);
		const { data, error } = await supabase
			.from("puzzles")
			.select("id, fen, side_to_move, rating")
			.eq("is_active", true)
			.order("id", { ascending: true })
			.range(index, index)
			.single();

		if (error) throw error;
		return { ...data, date: dateKey };
	}

	async getById(id) {
		const { data, error } = await supabase
			.from("puzzles")
			.select("id, fen, side_to_move, rating, solution_moves")
			.eq("id", id)
			.eq("is_active", true)
			.maybeSingle();

		if (error) throw error;
		return data;
	}
}

module.exports = new PuzzleModel();
module.exports.dailyPuzzleIndex = dailyPuzzleIndex;
module.exports.utcDateKey = utcDateKey;
