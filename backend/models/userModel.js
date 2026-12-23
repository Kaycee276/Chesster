const crypto = require("crypto");
const { classifyOpening, OPENING_PREFIX_PLIES } = require("../services/openingClassification");
const supabase = require("../config/supabase");
const eventBus = require("../services/eventBus");
const { executeWithRetry, OptimisticLockError } = require("../database/transactionRetry");

const REFERRAL_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function generateReferralCode() {
	const bytes = crypto.randomBytes(8);
	return Array.from(bytes, (byte) => REFERRAL_ALPHABET[byte % REFERRAL_ALPHABET.length]).join("");
}

const { getRedisClient } = require("../config/redis");

// Profiles only change when a match ends or the owner edits them, so they
// are cached for 10 minutes and explicitly invalidated on those events.
const PROFILE_CACHE_TTL_SECONDS = 600;
const RECENT_MATCHES_LIMIT = 10;
const RECENT_MATCH_COLUMNS =
	"id, game_code, game_type, variant, status, winner, end_reason, player_white_address, player_black_address, wager_amount, move_count, time_control_preset, created_at, updated_at";

function profileCacheKey(address) {
	return `cache:profile:${address}`;
}

function percentage(part, total) {
	return total > 0 ? Math.round((part / total) * 1000) / 10 : 0;
}

/** Summarise a finished game from `address`'s point of view. */
function toRecentMatch(game, address) {
	const color = game.player_white_address === address ? "white" : "black";
	let result = "draw";
	if (game.winner === color) result = "win";
	else if (game.winner === "white" || game.winner === "black") result = "loss";

	return {
		gameCode: game.game_code,
		mode: game.time_control_preset || null,
		color,
		opponent: color === "white" ? game.player_black_address : game.player_white_address,
		result,
		endReason: game.end_reason || null,
		wagerAmount: game.wager_amount ?? null,
		moveCount: game.move_count ?? 0,
		endedAt: game.updated_at || game.created_at || null,
	};
}

// Keep the public profile payload small: read only six coordinate pairs for
// each of the ten recent games, and return the inferred family rather than logs.
async function openingForMatch(game) {
	if (!game.id || (game.variant && game.variant !== "standard") ||
	    (game.game_type && game.game_type !== "chess")) return classifyOpening([]);
	const { data, error } = await supabase.from("moves")
	  .select("move_number, from_position, to_position")
	  .eq("game_id", game.id)
	  .order("move_number", { ascending: true })
	  .limit(OPENING_PREFIX_PLIES);
	if (error) throw error;
	return classifyOpening(data || []);
}

/**
 * UserModel — Supabase-backed storage for player profiles.
 * A "user" is identified by their Stellar wallet address (same address used
 * for game participation / escrow), so no separate signup/password flow is
 * required — see authService.js for the challenge/signature login flow that
 * proves ownership of the address before a profile can be read or edited.
 */
class UserModel {
	/**
	 * Fetch a user profile by wallet address, creating a default row the
	 * first time that address is seen (e.g. right after a successful login).
	 */
	async findOrCreateByAddress(address, referralCode = null) {
		const { data: existing, error: fetchError } = await supabase
			.from("users")
			.select("*")
			.eq("wallet_address", address)
			.maybeSingle();

		if (fetchError) throw fetchError;
		if (existing) {
			if (referralCode && !existing.referred_by_wallet) {
				return this.linkReferrer(address, referralCode);
			}
			return existing;
		}

		let referredByWallet = null;
		if (referralCode) {
			const referrer = await this.getByReferralCode(referralCode);
			if (referrer.wallet_address === address) throw new Error("A wallet cannot refer itself");
			referredByWallet = referrer.wallet_address;
		}

		for (let attempt = 0; attempt < 5; attempt += 1) {
			const { data, error } = await supabase
				.from("users")
				.insert({
					wallet_address: address,
					username: address.slice(0, 8),
					referral_code: generateReferralCode(),
					referred_by_wallet: referredByWallet,
				})
				.select()
				.single();

			if (!error) {
				eventBus.publish("player.registered", {
					userId: data.id,
					walletAddress: data.wallet_address,
				}).catch(() => {});
				return data;
			}
			if (error.code !== "23505" || !String(error.message).includes("referral_code")) throw error;
		}

		throw new Error("Unable to allocate a unique referral code");
	}

	async getByReferralCode(referralCode) {
		const normalizedCode = String(referralCode).trim().toUpperCase();
		const { data, error } = await supabase
			.from("users")
			.select("wallet_address")
			.eq("referral_code", normalizedCode)
			.maybeSingle();
		if (error) throw error;
		if (!data) throw new Error("Referral code not found");
		return data;
	}

	async linkReferrer(address, referralCode) {
		const referrer = await this.getByReferralCode(referralCode);
		if (referrer.wallet_address === address) throw new Error("A wallet cannot refer itself");

		const { data, error } = await supabase
			.from("users")
			.update({ referred_by_wallet: referrer.wallet_address })
			.eq("wallet_address", address)
			.is("referred_by_wallet", null)
			.select()
			.maybeSingle();
		if (error) throw error;
		return data || this.getByAddress(address);
	}

	/**
	 * Public profile with aggregated match statistics and recent matches,
	 * served from Redis (`cache:profile:<address>`) when possible. Any Redis
	 * failure silently falls back to PostgreSQL. Returns null if no such user.
	 */
	async getUserProfile(address) {
		const redis = getRedisClient();
		const key = profileCacheKey(address);

		if (redis) {
			try {
				const cached = await redis.get(key);
				if (cached) return JSON.parse(cached);
			} catch (err) {
				console.warn(`[UserModel] profile cache read failed for ${address}: ${err.message}`);
			}
		}

		const profile = await this.fetchProfileFromDB(address);

		if (redis && profile) {
			try {
				await redis.setex(key, PROFILE_CACHE_TTL_SECONDS, JSON.stringify(profile));
			} catch (err) {
				console.warn(`[UserModel] profile cache write failed for ${address}: ${err.message}`);
			}
		}
		return profile;
	}

	/** Build a profile straight from the database (no cache). */
	async fetchProfileFromDB(address) {
		const matchesAs = (column) =>
			supabase
				.from("games")
				.select(RECENT_MATCH_COLUMNS)
				.eq(column, address)
				.eq("status", "finished")
				.order("updated_at", { ascending: false })
				.limit(RECENT_MATCHES_LIMIT);

		const [userResult, statsResult, asWhite, asBlack] = await Promise.all([
			supabase.from("users").select("*").eq("wallet_address", address).maybeSingle(),
			supabase.from("player_stats").select("*").eq("wallet_address", address).maybeSingle(),
			matchesAs("player_white_address"),
			matchesAs("player_black_address"),
		]);

		for (const { error } of [userResult, statsResult, asWhite, asBlack]) {
			if (error) throw error;
		}
		const user = userResult.data;
		if (!user) return null;

		const stats = statsResult.data || {};
		const wins = stats.wins || 0;
		const losses = stats.losses || 0;
		const draws = stats.draws || 0;
		const gamesPlayed = stats.games_played || wins + losses + draws;

		const recentGames = [...(asWhite.data || []), ...(asBlack.data || [])]
			.sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")))
			.slice(0, RECENT_MATCHES_LIMIT);
		const recentMatches = await Promise.all(recentGames.map(async (game) => ({
			...toRecentMatch(game, address),
			...await openingForMatch(game),
		})));

		return {
			...user,
			rating: user.elo_rating ?? null,
			stats: {
				gamesPlayed,
				wins,
				losses,
				draws,
				winRate: percentage(wins, gamesPlayed),
				lossRate: percentage(losses, gamesPlayed),
				drawRate: percentage(draws, gamesPlayed),
			},
			recentMatches,
		};
	}

	/** Drop cached profiles. Never throws: a failed delete just waits out the TTL. */
	async invalidateProfileCache(...addresses) {
		const keys = [...new Set(addresses.filter(Boolean))].map(profileCacheKey);
		const redis = getRedisClient();
		if (!redis || keys.length === 0) return;
		try {
			await redis.del(...keys);
		} catch (err) {
			console.warn(`[UserModel] profile cache invalidation failed: ${err.message}`);
		}
	}

	/** Invalidate both players' profiles once a match has concluded. */
	async invalidateProfilesForGame(game) {
		if (!game || game.status !== "finished") return;
		await this.invalidateProfileCache(game.player_white_address, game.player_black_address);
	}

	/**
	 * Fetch compact public profile details for lobby challenge creators.
	 * League/rating data lives in `players`, while display names can be stored
	 * in either `players` or `users`. Missing rows and lookup failures degrade
	 * to an empty map so the lobby still works for unrated wallets.
	 */
	async getLobbyProfiles(addresses = []) {
		const uniqueAddresses = [...new Set(addresses.filter(Boolean))];
		const profiles = new Map();
		if (uniqueAddresses.length === 0) return profiles;

		const [playersResult, usersResult] = await Promise.allSettled([
			supabase
				.from("players")
				.select("wallet_address, username, elo_rating")
				.in("wallet_address", uniqueAddresses),
			supabase
				.from("users")
				.select("wallet_address, username")
				.in("wallet_address", uniqueAddresses),
		]);

		for (const result of [playersResult, usersResult]) {
			if (result.status !== "fulfilled" || result.value?.error) continue;
			for (const row of result.value?.data || []) {
				if (!row?.wallet_address) continue;
				const current = profiles.get(row.wallet_address) || {};
				profiles.set(row.wallet_address, {
					...current,
					...(row.username ? { username: row.username } : {}),
					...(row.elo_rating !== undefined && row.elo_rating !== null
						? { elo_rating: Number(row.elo_rating) }
						: {}),
				});
			}
		}

		return profiles;
	}

	async getByAddress(address) {
		const { data, error } = await supabase
			.from("users")
			.select("*")
			.eq("wallet_address", address)
			.maybeSingle();

		if (error) throw error;
		if (!data) throw new Error("Profile not found");
		return data;
	}

	/**
	 * Update customizable profile fields. Only a known allow-list of columns
	 * may be changed here so authenticated users can't overwrite internal
	 * bookkeeping columns (wallet_address, created_at, ...).
	 */
	async updateProfile(address, updates = {}) {
		const ALLOWED_FIELDS = ["username", "avatar_url", "bio", "country", "email"];
		const sanitized = {};

		for (const field of ALLOWED_FIELDS) {
			if (updates[field] !== undefined) {
				sanitized[field] = updates[field] === null ? null : String(updates[field]);
			}
		}

		if (Object.keys(sanitized).length === 0) {
			throw new Error("No valid profile fields to update");
		}

		if (sanitized.username !== undefined && sanitized.username.trim().length === 0) {
			throw new Error("Username cannot be empty");
		}
		if (sanitized.email !== undefined) {
			sanitized.email = sanitized.email.trim().toLowerCase();
			if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sanitized.email)) {
				throw new Error("Email address is invalid");
			}
		}

		const { data, error } = await supabase
			.from("users")
			.update(sanitized)
			.eq("wallet_address", address)
			.select()
			.single();

		if (error) throw error;
		if (!data) throw new Error("Profile not found");
		await this.invalidateProfileCache(address);
		return data;
	}

	/**
	 * Redact profile data and purge attributable communications in one database
	 * transaction. Historical games and their move rows are intentionally kept.
	 */
	async anonymizeUser(address) {
		const { data, error } = await supabase.rpc("anonymize_user_data", {
			p_wallet_address: address,
		});

		if (error) throw error;
		if (!data) throw new Error("Profile not found");
		await this.invalidateProfileCache(address);
		return data;
	}

	async recordPuzzleSolve(address, puzzleId, solvedOn, points = 10) {
		const { data, error } = await supabase.rpc("record_puzzle_solve", {
			p_wallet_address: address,
			p_puzzle_id: puzzleId,
			p_solved_on: solvedOn,
			p_points: points,
		});

		if (error) throw error;
		if (!data) throw new Error("Player profile not found");
		await this.invalidateProfileCache(address);
		return data;
	}

	/**
	 * Optimistic-locking update for concurrent rating/stats writes (#472).
	 * Reads the current `version`, then does a conditional
	 * `UPDATE ... SET patch, version = version+1 WHERE wallet_address = $id
	 * AND version = $currentVersion`. Zero matched rows → OptimisticLockError.
	 * Retries up to 3 times with exponential backoff + jitter via
	 * transactionRetry.executeWithRetry.
	 *
	 * @param {string} address - wallet address (users.wallet_address)
	 * @param {(current: object) => object} buildPatch - derives update fields from current row
	 * @param {object} [options] - { maxRetries = 3, table = "users", idColumn = "wallet_address" }
	 */
	async updateWithOptimisticLock(address, buildPatch, options = {}) {
		const { maxRetries = 3, table = "users", idColumn = "wallet_address" } = options;
		return executeWithRetry(
			async () => {
				const { data: current, error: fetchError } = await supabase
					.from(table)
					.select("*")
					.eq(idColumn, address)
					.maybeSingle();
				if (fetchError) throw fetchError;
				if (!current) throw new Error("Profile not found");
				const hasVersion = current && Object.prototype.hasOwnProperty.call(current, "version");
				const currentVersion = current.version ?? 1;
				const patch = buildPatch(current) || {};
				let updateQuery = supabase
					.from(table)
					.update(hasVersion ? { ...patch, version: currentVersion + 1 } : { ...patch })
					.eq(idColumn, address);
				// Enforce WHERE version = $currentVersion only when the column exists
				// (keeps old DBs / unit-test fakes without `version` working).
				if (hasVersion) updateQuery = updateQuery.eq("version", currentVersion);
				const { data, error: updateError } = await updateQuery.maybeSingle();
				if (updateError) throw updateError;
				if (!data) {
					throw new OptimisticLockError(
						`Concurrent modification for ${address} (version ${currentVersion})`
					);
				}
				if (table === "users") await this.invalidateProfileCache(address);
				return data;
			},
			{ maxRetries, baseDelayMs: 100, context: `${table}-optimistic-update` }
		);
	}

	/**
	 * Rating/stats update using optimistic locking (#472).
	 * Example: updateWithOptimisticLock(addr, (u) => ({ elo_rating: newRating })).
	 */
	async updateRatingWithOptimisticLock(address, newRating, options = {}) {
		return this.updateWithOptimisticLock(
			address,
			() => ({ elo_rating: newRating }),
			{ table: options.table || "users", ...options }
		);
	}
}

module.exports = new UserModel();
module.exports.generateReferralCode = generateReferralCode;
