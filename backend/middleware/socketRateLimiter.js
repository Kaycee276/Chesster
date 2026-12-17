const { isIP } = require("node:net");
const proxyaddr = require("proxy-addr");
const { getRedisClient } = require("../config/redis");
const { normalizeIPv6 } = require("../utils/ipUtils");

// Refill and consume in one operation across all backend instances. Refresh
// the TTL on every attempt so inactive buckets disappear after one minute.
const CONSUME_TOKEN = `
local now = tonumber(ARGV[1])
local capacity = tonumber(ARGV[2])
local window = tonumber(ARGV[3])
local bucket = redis.call('HMGET', KEYS[1], 'tokens', 'updatedAt')
local tokens = tonumber(bucket[1]) or capacity
local updated = tonumber(bucket[2]) or now
tokens = math.min(capacity, tokens + math.max(0, now - updated) * capacity / window)
local allowed = 0
if tokens >= 1 then
  tokens = tokens - 1
  allowed = 1
end
redis.call('HSET', KEYS[1], 'tokens', tokens, 'updatedAt', math.max(now, updated))
redis.call('PEXPIRE', KEYS[1], window)
return {allowed, math.max(0, math.ceil((1 - tokens) * window / capacity))}
`;

// Atomic sliding-window counter. Expired entries are pruned before counting so
// every event in the window is represented by exactly one sorted-set member.
const CONSUME_SLIDING_WINDOW = `
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]
local cutoff = now - window
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', cutoff)
local count = tonumber(redis.call('ZCARD', KEYS[1]))
if count >= limit then
  local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  local retryAfter = 0
  if #oldest >= 2 then
    retryAfter = math.max(0, (tonumber(oldest[2]) + window) - now)
  end
  redis.call('PEXPIRE', KEYS[1], window)
  return {0, count, retryAfter}
end
redis.call('ZADD', KEYS[1], now, member)
redis.call('PEXPIRE', KEYS[1], window)
return {1, count + 1, 0}
`;

const EVENT_BUDGETS = Object.freeze({
	make_move: Object.freeze({ limit: 12, windowMs: 5_000 }),
	chat_message: Object.freeze({ limit: 5, windowMs: 10_000 }),
	offer_draw: Object.freeze({ limit: 3, windowMs: 30_000 }),
	request_undo: Object.freeze({ limit: 3, windowMs: 30_000 }),
	join_game: Object.freeze({ limit: 15, windowMs: 10_000 }),
	spectate: Object.freeze({ limit: 15, windowMs: 10_000 }),
	default: Object.freeze({ limit: 30, windowMs: 10_000 }),
});

const EVENT_ALIASES = Object.freeze({
	"make-move": "make_move",
	make_move: "make_move",
	"send-chat": "chat_message",
	"chat-message": "chat_message",
	chat_message: "chat_message",
	spectator_message: "chat_message",
	"offer-draw": "offer_draw",
	"draw-offer": "offer_draw",
	"draw_offer": "offer_draw",
	"request-draw": "offer_draw",
	"request_draw": "offer_draw",
	offer_draw: "offer_draw",
	"request-undo": "request_undo",
	request_undo: "request_undo",
	"join-game": "join_game",
	join_game: "join_game",
	"spectator:join": "spectate",
	"spectator:join-game": "spectate",
	"spectator:reaction": "spectate",
	"spectator-sync": "spectate",
	spectator_sync: "spectate",
	spectate: "spectate",
});

const NON_ESSENTIAL_EVENTS = new Set(["chat_message", "offer_draw"]);
const FLOOD_WINDOW_MS = 60_000;
const MUTE_DURATION_MS = 60_000;

function normalizeIp(ip) {
	if (!isIP(ip || "")) return "unknown";
	if (isIP(ip) === 4) return ip;
	const normalized = normalizeIPv6(ip);
	if (normalized.startsWith("ipv4-mapped:")) return normalized.slice(12);
	// IPv4 mapped addresses also have a hexadecimal spelling.
	if (normalized.startsWith("0000:0000:0000:0000:0000:ffff:")) {
		const groups = normalized.split(":").slice(-2).map((part) => parseInt(part, 16));
		return [groups[0] >> 8, groups[0] & 255, groups[1] >> 8, groups[1] & 255].join(".");
	}
	return normalized;
}

function getClientIp(req, trustProxy = () => false) {
	let ip = req.socket?.remoteAddress || req.connection?.remoteAddress;
	if (ip && req.headers?.["x-forwarded-for"]) {
		try {
			ip = proxyaddr(req, trustProxy);
		} catch {
			// Malformed forwarding headers cannot create arbitrary bucket keys.
		}
	}
	return normalizeIp(ip);
}

function getSocketClientIp(socket, trustProxy = () => false) {
	const handshake = socket?.handshake || {};
	const req = {
		headers: handshake.headers || {},
		socket: {
			remoteAddress:
				handshake.address || socket?.conn?.remoteAddress || socket?.request?.socket?.remoteAddress,
		},
	};
	return getClientIp(req, trustProxy);
}

function normalizeSocketEventName(eventName) {
	if (typeof eventName !== "string") return "default";
	return EVENT_ALIASES[eventName] || eventName;
}

function estimatePacketBytes(packet) {
	try {
		const serialized = JSON.stringify(packet);
		return serialized === undefined ? 0 : Buffer.byteLength(serialized);
	} catch {
		return Number.POSITIVE_INFINITY;
	}
}

function buildEventLimits(overrides = {}) {
	const limits = {};
	for (const [name, budget] of Object.entries(EVENT_BUDGETS)) {
		limits[name] = { ...budget };
	}
	for (const [name, budget] of Object.entries(overrides || {})) {
		if (!budget || typeof budget !== "object") continue;
		const fallback = limits[name] || limits.default;
		limits[name] = {
			limit: Math.max(1, Number(budget.limit) || fallback.limit),
			windowMs: Math.max(1, Number(budget.windowMs) || fallback.windowMs),
		};
	}
	return limits;
}

/** Sliding-window event guard with optional Redis Lua and bounded local fallback. */
function createSocketEventGuard({
	redis: redisOption,
	getRedis = redisOption,
	limits: limitOverrides = {},
	maxPayloadBytes = 16 * 1024,
	maxEntries = 10_000,
	sweepIntervalMs = 60_000,
	trustedProxies = (process.env.TRUSTED_PROXIES || "").split(",").map((ip) => ip.trim()).filter(Boolean),
	now = Date.now,
	onFloodDisconnect = () => {},
	onEventThrottled = () => {},
	socket: boundSocket = null,
} = {}) {
	const trustProxy = trustedProxies.length ? proxyaddr.compile(trustedProxies) : () => false;
	const limits = buildEventLimits(limitOverrides);
	const maxWindowMs = Math.max(...Object.values(limits).map((budget) => budget.windowMs), FLOOD_WINDOW_MS);
	const localBuckets = new Map();
	const identityStates = new Map();
	const instanceId = Math.random().toString(36).slice(2);
	let sequence = 0;

	const getRedisClient = typeof getRedis === "function" ? getRedis : () => getRedis || null;

	function consumeLocalEvent(bucketKey, limit, windowMs, timestamp) {
		let entries = localBuckets.get(bucketKey);
		if (!entries) entries = [];
		const cutoff = timestamp - windowMs;
		while (entries.length && entries[0] <= cutoff) entries.shift();

		if (entries.length >= limit) {
			const retryAfterMs = Math.max(0, Math.ceil(entries[0] + windowMs - timestamp));
			localBuckets.delete(bucketKey);
			localBuckets.set(bucketKey, entries);
			return { allowed: false, count: entries.length, retryAfterMs };
		}

		entries.push(timestamp);
		localBuckets.delete(bucketKey);
		localBuckets.set(bucketKey, entries);
		if (localBuckets.size > maxEntries) {
			localBuckets.delete(localBuckets.keys().next().value);
		}
		return { allowed: true, count: entries.length, retryAfterMs: 0 };
	}

	async function checkEventRateLimit(identity, eventName, budget, timestamp) {
		const bucketKey = `${identity}:${eventName}`;
		const local = consumeLocalEvent(bucketKey, budget.limit, budget.windowMs, timestamp);
		try {
			const redis = getRedisClient();
			if (redis) {
				const member = `${timestamp}:${instanceId}:${++sequence}`;
				const result = await redis.eval(
					CONSUME_SLIDING_WINDOW,
					1,
					`ratelimit:ws_event:${bucketKey}`,
					timestamp,
					budget.windowMs,
					budget.limit,
					member
				);
				return {
					allowed: Number(result?.[0]) === 1,
					count: Number(result?.[1]) || 0,
					retryAfterMs: Number(result?.[2]) || 0,
				};
			}
		} catch {
			// Redis is an optimization; the local sliding window remains authoritative during outages.
		}
		return local;
	}

	function getIdentity(socket) {
		const wallet = socket?.data?.address || socket?.data?.walletAddress;
		if (typeof wallet === "string" && wallet.trim()) return `wallet:${wallet.trim()}`;
		return `ip:${getSocketClientIp(socket, trustProxy)}`;
	}

	function getIdentityState(identity, timestamp) {
		let state = identityStates.get(identity);
		if (!state) {
			state = { violations: [], mutedUntil: 0, lastSeen: timestamp };
			identityStates.set(identity, state);
			if (identityStates.size > maxEntries) {
				identityStates.delete(identityStates.keys().next().value);
			}
		}
		state.lastSeen = timestamp;
		const cutoff = timestamp - FLOOD_WINDOW_MS;
		while (state.violations.length && state.violations[0] <= cutoff) state.violations.shift();
		if (state.mutedUntil <= timestamp) state.mutedUntil = 0;
		identityStates.delete(identity);
		identityStates.set(identity, state);
		return state;
	}

	function registerViolation(identity, budget, timestamp) {
		const state = getIdentityState(identity, timestamp);
		state.violations.push(timestamp);
		const violations = state.violations.length;
		const severeThreshold = Math.max(10, budget.limit * 10);
		const muteThreshold = Math.max(3, budget.limit * 3);

		if (violations >= severeThreshold) {
			return { action: "disconnect", reason: "flood_protection", strike: violations };
		}
		if (state.mutedUntil > timestamp) {
			return { action: "mute", reason: "event_muted", strike: violations, mutedUntil: state.mutedUntil };
		}
		if (violations >= muteThreshold) {
			state.mutedUntil = timestamp + MUTE_DURATION_MS;
			return { action: "mute", reason: "sustained_flood", strike: violations, mutedUntil: state.mutedUntil };
		}
		return { action: "warn", reason: "event_rate_limit", strike: violations };
	}

	function emitWarning(socket, payload) {
		if (socket && typeof socket.emit === "function") {
			socket.emit("rate_limit_warning", payload);
		}
		onEventThrottled(payload);
	}

	function forceDisconnect(socket) {
		try {
			onFloodDisconnect();
		} catch {
			// Metrics must never prevent the protective disconnect.
		}
		if (socket && socket.data && typeof socket.data === "object") {
			socket.data.disconnectReason = "flood_protection";
		}
		if (socket?.conn && typeof socket.conn.close === "function") {
			try {
				socket.conn.close("flood_protection");
			} catch {
				// Fall through to the namespace-level disconnect.
			}
		}
		if (typeof socket?.disconnect === "function") socket.disconnect(true);
	}

	async function processEvent(socket, packet, next) {
		const rawEvent = Array.isArray(packet) ? packet[0] : packet;
		if (typeof rawEvent !== "string") {
			next();
			return;
		}
		const normalizedEvent = normalizeSocketEventName(rawEvent);
		const timestamp = now();

		if (estimatePacketBytes(packet) > maxPayloadBytes) {
			emitWarning(socket, {
				event: rawEvent,
				normalizedEvent,
				reason: "payload_too_large",
				action: "drop",
				retryAfterMs: 0,
				maxPayloadBytes,
				strike: 0,
			});
			return;
		}

		const identity = getIdentity(socket);
		const budget = limits[normalizedEvent] || limits.default;
		const state = getIdentityState(identity, timestamp);

		if (state.mutedUntil > timestamp && NON_ESSENTIAL_EVENTS.has(normalizedEvent)) {
			const outcome = registerViolation(identity, budget, timestamp);
			const warning = {
				event: rawEvent,
				normalizedEvent,
				limit: budget.limit,
				windowMs: budget.windowMs,
				retryAfterMs: outcome.mutedUntil ? outcome.mutedUntil - timestamp : state.mutedUntil - timestamp,
				strike: outcome.strike,
				action: outcome.action,
				reason: outcome.reason,
			};
			emitWarning(socket, warning);
			if (outcome.action === "disconnect") forceDisconnect(socket);
			return;
		}

		const result = await checkEventRateLimit(identity, normalizedEvent, budget, timestamp);
		if (result.allowed) {
			next();
			return;
		}

		const outcome = registerViolation(identity, budget, timestamp);
		emitWarning(socket, {
			event: rawEvent,
			normalizedEvent,
			limit: budget.limit,
			windowMs: budget.windowMs,
			retryAfterMs: Math.max(0, Math.ceil(result.retryAfterMs || 0)),
			strike: outcome.strike,
			action: outcome.action,
			reason: outcome.reason,
		});
		if (outcome.action === "disconnect") forceDisconnect(socket);
	}

	async function runGuard(socket, packet, next) {
		const callback = typeof next === "function" ? next : () => {};
		try {
			await processEvent(socket, packet, callback);
		} catch {
			// Fail open only if the guard itself is misconfigured; normal limiter failures use fallback state.
			callback();
		}
	}

	async function socketEventGuard(first, second, third) {
		if (boundSocket) return runGuard(boundSocket, first, second);
		if ((Array.isArray(first) || typeof first === "string") && typeof second === "function") {
			return runGuard(null, Array.isArray(first) ? first : [first], second);
		}
		if (Array.isArray(second) || typeof second === "string") {
			return runGuard(first, Array.isArray(second) ? second : [second], third);
		}
		return runGuard(first, second, third);
	}

	function sweep() {
		const timestamp = now();
		for (const [key, entries] of localBuckets) {
			const last = entries[entries.length - 1];
			if (last === undefined || timestamp - last >= maxWindowMs) localBuckets.delete(key);
		}
		for (const [key, state] of identityStates) {
			const activeMute = state.mutedUntil > timestamp;
			if (!activeMute && timestamp - state.lastSeen >= maxWindowMs) identityStates.delete(key);
		}
	}

	const timer = setInterval(sweep, sweepIntervalMs);
	if (typeof timer.unref === "function") timer.unref();

	socketEventGuard.forSocket = (socket) => (packet, next) => runGuard(socket, packet, next);
	socketEventGuard.reset = () => {
		localBuckets.clear();
		identityStates.clear();
	};
	socketEventGuard.close = () => {
		clearInterval(timer);
		socketEventGuard.reset();
	};
	socketEventGuard.sweep = sweep;
	socketEventGuard.stats = () => ({
		localBuckets: localBuckets.size,
		identityStates: identityStates.size,
	});
	return socketEventGuard;
}

/** Redis token bucket with a bounded LRU shadow for temporary outages. */
function createSocketRateLimiter({
	windowMs = 60_000,
	max = 30,
	maxEntries = 10_000,
	message = "Too many connection attempts",
	getRedis = getRedisClient,
	now = Date.now,
	trustedProxies = (process.env.TRUSTED_PROXIES || "").split(",").map((ip) => ip.trim()).filter(Boolean),
} = {}) {
	const trustProxy = trustedProxies.length ? proxyaddr.compile(trustedProxies) : () => false;
	const buckets = new Map();

	function consumeLocal(ip, timestamp) {
		let bucket = buckets.get(ip);
		if (!bucket || timestamp >= bucket.expiresAt) {
			bucket = { tokens: max, updatedAt: timestamp };
		}
		bucket.tokens = Math.min(max, bucket.tokens + Math.max(0, timestamp - bucket.updatedAt) * max / windowMs);
		const allowed = bucket.tokens >= 1;
		if (allowed) bucket.tokens -= 1;
		bucket.updatedAt = Math.max(timestamp, bucket.updatedAt);
		bucket.expiresAt = timestamp + windowMs;
		buckets.delete(ip);
		buckets.set(ip, bucket);
		if (buckets.size > maxEntries) buckets.delete(buckets.keys().next().value);
		return { allowed, retryAfterMs: Math.max(0, Math.ceil((1 - bucket.tokens) * windowMs / max)) };
	}

	async function checkHandshakeRateLimit(ip) {
		const timestamp = now();
		const local = consumeLocal(ip, timestamp);
		try {
			const redis = getRedis();
			if (redis) {
				const [allowed, retryAfterMs] = await redis.eval(CONSUME_TOKEN, 1, `ratelimit:ws_handshake:${ip}`, timestamp, max, windowMs);
				return { allowed: allowed === 1, retryAfterMs };
			}
		} catch {
			// Redis commands fail fast; use the shadow bucket during an outage.
		}
		return local;
	}

	async function socketRateLimiter(req, res, next) {
		// Existing polling requests and polling-to-WebSocket upgrades belong to
		// an already counted session. Invalid session IDs are rejected by Engine.IO.
		if (req._query?.sid) return next();
		const result = await checkHandshakeRateLimit(getClientIp(req, trustProxy));
		if (result.allowed) return next();
		const body = JSON.stringify({ success: false, error: message });
		const retryAfter = String(Math.max(1, Math.ceil(result.retryAfterMs / 1000)));
		if (req.headers?.upgrade?.toLowerCase() === "websocket") {
			// Engine.IO's upgrade response shim ignores writeHead and end destroys
			// the socket. Send the HTTP rejection before closing it instead.
			req.socket.end(`HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\nContent-Type: application/json\r\nRetry-After: ${retryAfter}\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
		} else {
			res.writeHead(429, { "Content-Type": "application/json", "Retry-After": retryAfter });
			res.end(body);
		}
	}

	socketRateLimiter.checkHandshakeRateLimit = checkHandshakeRateLimit;
	socketRateLimiter.reset = () => buckets.clear();
	return socketRateLimiter;
}

module.exports = {
	EVENT_BUDGETS,
	createSocketEventGuard,
	createSocketRateLimiter,
	getClientIp,
	normalizeSocketEventName,
};
