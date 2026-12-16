const axios = require("axios");
const crypto = require("crypto");
const chessEngine = require("./chessEngine");
const { getRedisClient } = require("../config/redis");

const DEFAULT_SYZYGY_URL = "https://tablebase.lichess.ovh/standard";
const CACHE_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
const DEFAULT_TIMEOUT_MS = 2500;
const DEFAULT_FAILURE_THRESHOLD = 5;
const DEFAULT_COOLDOWN_MS = 60_000;

function countPiecesInFen(fen) {
	const placement = String(fen || "").trim().split(/\s+/)[0] || "";
	let count = 0;
	for (const ch of placement) {
		if (/[pnbrqkPNBRQK]/.test(ch)) count += 1;
	}
	return count;
}

function normalizeTablebaseFen(fen) {
	const parts = String(fen || "").trim().split(/\s+/);
	if (parts.length < 4) return String(fen || "").trim();
	return `${parts[0]} ${parts[1]} ${parts[2]} ${parts[3]} 0 1`;
}

function buildCacheKey(normalizedFen) {
	const hash = crypto.createHash("sha256").update(normalizedFen).digest("hex");
	return `chesster:syzygy:${hash}`;
}

function normalizeSyzygyResponse(data = {}) {
	return {
		category: data.category ?? null,
		dtz: data.dtz ?? null,
		dtm: data.dtm ?? null,
		checkmate: Boolean(data.checkmate),
		stalemate: Boolean(data.stalemate),
		moves: Array.isArray(data.moves)
			? data.moves.map((m) => ({
					uci: m.uci,
					san: m.san,
					category: m.category ?? null,
					dtz: m.dtz ?? null,
				}))
			: [],
	};
}

class EndgameService {
	constructor({
		http = axios,
		redis = null,
		apiUrl = process.env.SYZYGY_API_URL || DEFAULT_SYZYGY_URL,
		timeoutMs = DEFAULT_TIMEOUT_MS,
		failureThreshold = DEFAULT_FAILURE_THRESHOLD,
		cooldownMs = DEFAULT_COOLDOWN_MS,
	} = {}) {
		this.http = http;
		this._redis = redis;
		this.apiUrl = apiUrl;
		this.timeoutMs = timeoutMs;
		this.failureThreshold = failureThreshold;
		this.cooldownMs = cooldownMs;
		this.consecutiveFailures = 0;
		this.circuitOpenedAt = null;
	}

	_getRedis() {
		if (this._redis) return this._redis;
		try {
			return getRedisClient();
		} catch {
			return null;
		}
	}

	_isCircuitOpen(now = Date.now()) {
		if (this.consecutiveFailures < this.failureThreshold || this.circuitOpenedAt === null) {
			return false;
		}
		return now - this.circuitOpenedAt < this.cooldownMs;
	}

	_recordFailure(now = Date.now()) {
		this.consecutiveFailures += 1;
		if (this.consecutiveFailures >= this.failureThreshold && this.circuitOpenedAt === null) {
			this.circuitOpenedAt = now;
		}
	}

	_recordSuccess() {
		this.consecutiveFailures = 0;
		this.circuitOpenedAt = null;
	}

	async probe(fen) {
		if (!fen || typeof fen !== "string" || !chessEngine.isValidFenStructure(fen.trim())) {
			const err = new Error("Invalid FEN structure");
			err.statusCode = 400;
			throw err;
		}

		const trimmedFen = fen.trim();
		const pieceCount = countPiecesInFen(trimmedFen);
		if (pieceCount > 7) {
			return {
				eligible: false,
				reason: "piece_count_exceeds_7",
				pieceCount,
			};
		}

		const normalizedFen = normalizeTablebaseFen(trimmedFen);
		const cacheKey = buildCacheKey(normalizedFen);
		const redis = this._getRedis();

		if (redis && typeof redis.get === "function") {
			try {
				const cached = await redis.get(cacheKey);
				if (cached) {
					return {
						eligible: true,
						cached: true,
						...JSON.parse(cached),
					};
				}
			} catch {
				// Graceful degradation when Redis fails
			}
		}

		if (this._isCircuitOpen()) {
			const err = new Error("Syzygy tablebase service temporarily unavailable");
			err.statusCode = 503;
			err.degraded = true;
			throw err;
		}

		try {
			const response = await this.http.get(this.apiUrl, {
				params: { fen: normalizedFen },
				timeout: this.timeoutMs,
			});
			this._recordSuccess();
			const normalized = normalizeSyzygyResponse(response?.data || {});

			if (redis && typeof redis.set === "function") {
				try {
					await redis.set(cacheKey, JSON.stringify(normalized), "EX", CACHE_TTL_SECONDS);
				} catch {
					// Ignore Redis write failure
				}
			}

			return {
				eligible: true,
				cached: false,
				...normalized,
			};
		} catch (error) {
			this._recordFailure();
			const err = new Error(`Syzygy probe failed: ${error.message}`);
			err.statusCode = 503;
			err.degraded = true;
			throw err;
		}
	}
}

module.exports = new EndgameService();
module.exports.EndgameService = EndgameService;
module.exports.countPiecesInFen = countPiecesInFen;
module.exports.normalizeTablebaseFen = normalizeTablebaseFen;
module.exports.buildCacheKey = buildCacheKey;
