const http = require("node:http");
const { Server } = require("socket.io");
const { io: Client } = require("socket.io-client");
const Redis = require("ioredis-mock");
const { createSocketEventGuard, createSocketRateLimiter, getClientIp } = require("../middleware/socketRateLimiter");

function mockReq(overrides = {}) {
	return { headers: {}, socket: { remoteAddress: "203.0.113.5" }, ...overrides };
}
function mockRes() {
	return { writeHead: jest.fn(), end: jest.fn() };
}

function handshakeRequest(url, upgrade = false) {
	return new Promise((resolve, reject) => {
		const req = http.get(`${url}/socket.io/?EIO=4&transport=${upgrade ? "websocket" : "polling"}`, {
			headers: upgrade ? {
				Connection: "Upgrade", Upgrade: "websocket",
				"Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
			} : {},
		}, (res) => {
			let body = "";
			res.on("data", (chunk) => { body += chunk; });
			res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
		});
		req.on("upgrade", (res, socket) => {
			socket.destroy();
			resolve({ status: res.statusCode });
		});
		req.on("error", reject);
	});
}

describe("WebSocket handshake token bucket", () => {
	let redis;
	let timestamp;
	let limiter;
	beforeEach(async () => {
		redis = new Redis();
		await redis.flushall();
		timestamp = Date.now();
		limiter = createSocketRateLimiter({ getRedis: () => redis, now: () => timestamp });
	});
	afterEach(() => redis.disconnect());
	const attempt = (limiter, ip = "203.0.113.5") => limiter.checkHandshakeRateLimit(ip);

	test("allows 30 attempts and rejects the 31st with HTTP 429", async () => {
		for (let i = 0; i < 30; i++) expect((await attempt(limiter)).allowed).toBe(true);
		const next = jest.fn();
		const res = mockRes();
		await limiter(mockReq(), res, next);
		expect(next).not.toHaveBeenCalled();
		expect(res.writeHead).toHaveBeenCalledWith(429, { "Content-Type": "application/json", "Retry-After": "2" });
		expect(JSON.parse(res.end.mock.calls[0][0])).toEqual({ success: false, error: "Too many connection attempts" });
	});

	test("shares the limit atomically across instances under concurrent requests", async () => {
		const other = createSocketRateLimiter({ getRedis: () => redis, now: () => timestamp });
		const results = await Promise.all(Array.from({ length: 40 }, (_, i) => attempt(i % 2 ? limiter : other)));
		expect(results.filter((result) => result.allowed)).toHaveLength(30);
		expect(results.filter((result) => !result.allowed)).toHaveLength(10);
	});

	test("refills one token every two seconds and never exceeds the capacity", async () => {
		for (let i = 0; i < 30; i++) await attempt(limiter);
		timestamp += 1999;
		expect((await attempt(limiter)).allowed).toBe(false);
		timestamp += 1;
		expect((await attempt(limiter)).allowed).toBe(true);
		expect((await attempt(limiter)).allowed).toBe(false);
		timestamp += 120000;
		for (let i = 0; i < 30; i++) expect((await attempt(limiter)).allowed).toBe(true);
		expect((await attempt(limiter)).allowed).toBe(false);
	});

	test("sets and refreshes the 60 second inactivity expiration", async () => {
		const key = "ratelimit:ws_handshake:203.0.113.5";
		await attempt(limiter);
		expect(await redis.pttl(key)).toBeGreaterThan(59000);
		await redis.pexpire(key, 1000);
		await attempt(limiter);
		expect(await redis.pttl(key)).toBeGreaterThan(59000);
		expect(await redis.pttl(key)).toBeLessThanOrEqual(60000);
	});

	test("separates IP buckets and recreates an expired Redis bucket", async () => {
		for (let i = 0; i < 30; i++) await attempt(limiter);
		expect((await attempt(limiter)).allowed).toBe(false);
		expect((await attempt(limiter, "203.0.113.6")).allowed).toBe(true);
		await redis.del("ratelimit:ws_handshake:203.0.113.5");
		expect((await attempt(limiter)).allowed).toBe(true);
	});

	test("uses the same limit when Redis is disabled", async () => {
		const local = createSocketRateLimiter({ getRedis: () => null, now: () => timestamp });
		for (let i = 0; i < 30; i++) expect((await attempt(local)).allowed).toBe(true);
		expect((await attempt(local)).allowed).toBe(false);
		timestamp += 2000;
		expect((await attempt(local)).allowed).toBe(true);
	});

	test("preserves attempts from before a Redis outage and recovers afterward", async () => {
		for (let i = 0; i < 30; i++) await attempt(limiter);
		jest.spyOn(redis, "eval").mockRejectedValue(new Error("Redis unavailable"));
		expect((await attempt(limiter)).allowed).toBe(false);
		timestamp += 2000;
		expect((await attempt(limiter)).allowed).toBe(true);
		redis.eval.mockRestore();
		expect((await attempt(limiter)).allowed).toBe(true);
		expect((await attempt(limiter)).allowed).toBe(false);
	});

	test("bounds fallback memory and evicts the least recently used IP", async () => {
		const local = createSocketRateLimiter({ max: 1, maxEntries: 2, getRedis: () => null, now: () => timestamp });
		await attempt(local, "203.0.113.1");
		await attempt(local, "203.0.113.2");
		expect((await attempt(local, "203.0.113.1")).allowed).toBe(false);
		await attempt(local, "203.0.113.3");
		expect((await attempt(local, "203.0.113.1")).allowed).toBe(false);
		expect((await attempt(local, "203.0.113.2")).allowed).toBe(true);
	});

	test("expires inactive fallback entries and supports resetting local state", async () => {
		const local = createSocketRateLimiter({ max: 1, getRedis: () => null, now: () => timestamp });
		await attempt(local);
		expect((await attempt(local)).allowed).toBe(false);
		timestamp += 60000;
		expect((await attempt(local)).allowed).toBe(true);
		local.reset();
		expect((await attempt(local)).allowed).toBe(true);
	});

	test("does not count requests belonging to an existing Engine.IO session", async () => {
		const next = jest.fn();
		await limiter(mockReq({ _query: { sid: "existing-session" } }), mockRes(), next);
		expect(next).toHaveBeenCalledTimes(1);
		expect(await redis.keys("ratelimit:ws_handshake:*")).toEqual([]);
	});

	test("limits loopback IPs and ignores spoofed forwarding headers", async () => {
		const local = createSocketRateLimiter({ max: 1, getRedis: () => null, trustedProxies: [] });
		await local(mockReq({ socket: { remoteAddress: "127.0.0.1" }, headers: { "x-forwarded-for": "203.0.113.1" } }), mockRes(), jest.fn());
		const res = mockRes();
		await local(mockReq({ socket: { remoteAddress: "127.0.0.1" }, headers: { "x-forwarded-for": "203.0.113.2" } }), res, jest.fn());
		expect(res.writeHead).toHaveBeenCalledWith(429, expect.anything());
	});

	test("uses the first untrusted peer behind configured trusted proxies", async () => {
		const local = createSocketRateLimiter({ max: 1, getRedis: () => null, trustedProxies: ["loopback"] });
		for (const forwarded of ["1.1.1.1, 203.0.113.5", "2.2.2.2, 203.0.113.5"]) {
			const res = mockRes();
			await local(mockReq({ socket: { remoteAddress: "127.0.0.1" }, headers: { "x-forwarded-for": forwarded } }), res, jest.fn());
			if (forwarded.startsWith("2")) expect(res.writeHead).toHaveBeenCalledWith(429, expect.anything());
			else expect(res.writeHead).not.toHaveBeenCalled();
		}
	});
});

describe("handshake IP normalization", () => {
	test.each([
		["203.0.113.5", "203.0.113.5"],
		["::ffff:203.0.113.5", "203.0.113.5"],
		["::ffff:cb00:7105", "203.0.113.5"],
		["2001:DB8::1", "2001:0db8:0000:0000:0000:0000:0000:0001"],
		["bogus", "unknown"],
	])("normalizes %s to %s", (ip, expected) => {
		expect(getClientIp(mockReq({ socket: { remoteAddress: ip } }))).toBe(expected);
	});
	test("handles missing socket information and older connection objects", () => {
		expect(getClientIp({ headers: {} })).toBe("unknown");
		expect(getClientIp({ connection: { remoteAddress: "203.0.113.5" } })).toBe("203.0.113.5");
	});
});

describe("limiter attached to the real Engine.IO server", () => {
	let httpServer;
	let io;
	let url;
	afterEach(async () => {
		if (io) await new Promise((resolve) => io.close(resolve));
	});
	async function startServer(max = 2) {
		httpServer = http.createServer();
		io = new Server(httpServer);
		io.engine.use(createSocketRateLimiter({ max, getRedis: () => null, now: () => 1000, trustedProxies: [] }));
		await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
		url = `http://127.0.0.1:${httpServer.address().port}`;
	}

	test.each([false, true])("rejects excess initial handshakes before allocation (upgrade: %s)", async (upgrade) => {
		await startServer();
		expect((await handshakeRequest(url, upgrade)).status).toBe(upgrade ? 101 : 200);
		expect((await handshakeRequest(url, upgrade)).status).toBe(upgrade ? 101 : 200);
		const blocked = await handshakeRequest(url, upgrade);
		expect(blocked.status).toBe(429);
		expect(blocked.headers["retry-after"]).toBe("30");
		expect(JSON.parse(blocked.body).error).toBe("Too many connection attempts");
	});

	test("allows a legitimate polling session to connect and upgrade using one token", async () => {
		await startServer(1);
		const socket = Client(url, { reconnection: false });
		try {
			await new Promise((resolve, reject) => {
				socket.on("connect_error", reject);
				socket.io.engine.on("upgrade", resolve);
			});
			expect(socket.io.engine.transport.name).toBe("websocket");
			expect((await handshakeRequest(url)).status).toBe(429);
		} finally {
			socket.disconnect();
		}
	});
});

function mockEventSocket({ wallet, ip = "203.0.113.5" } = {}) {
	return {
		data: wallet ? { address: wallet } : {},
		handshake: { address: ip, headers: {} },
		emit: jest.fn(),
		disconnect: jest.fn(),
		conn: { close: jest.fn() },
	};
}

describe("Socket.IO per-event sliding-window guard", () => {
	let redis;
	let timestamp;
	let guard;
	beforeEach(async () => {
		redis = new Redis();
		await redis.flushall();
		timestamp = 1_000_000;
	});
	afterEach(() => {
		if (guard) guard.close();
		guard = null;
		redis.disconnect();
	});

	test("allows 12 bullet moves within 5s and throttles the 13th", async () => {
		const onEventThrottled = jest.fn();
		guard = createSocketEventGuard({ getRedis: () => null, now: () => timestamp, onEventThrottled });
		const socket = mockEventSocket({ wallet: "GBULLET" });

		for (let i = 0; i < 8; i++) {
			timestamp += 500;
			const next = jest.fn();
			await guard(socket, ["make-move", { gameCode: "BULLET", from: "e2", to: "e4" }], next);
			expect(next).toHaveBeenCalledTimes(1);
		}
		for (let i = 0; i < 4; i++) {
			const next = jest.fn();
			await guard(socket, ["make-move", { gameCode: "BULLET" }], next);
			expect(next).toHaveBeenCalledTimes(1);
		}
		expect(socket.emit).not.toHaveBeenCalled();

		const dropped = jest.fn();
		await guard(socket, ["make-move", { gameCode: "BULLET" }], dropped);
		expect(dropped).not.toHaveBeenCalled();
		expect(socket.emit).toHaveBeenCalledWith(
			"rate_limit_warning",
			expect.objectContaining({
				event: "make-move",
				normalizedEvent: "make_move",
				retryAfterMs: expect.any(Number),
				action: "warn",
			})
		);
		expect(onEventThrottled).toHaveBeenCalledTimes(1);
	});

	test("shares wallet buckets across rotating IPs and limits through Redis", async () => {
		guard = createSocketEventGuard({
			redis,
			now: () => timestamp,
			limits: { make_move: { limit: 2, windowMs: 5_000 } },
		});
		const first = mockEventSocket({ wallet: "GWALLET", ip: "198.51.100.1" });
		const second = mockEventSocket({ wallet: "GWALLET", ip: "198.51.100.2" });

		for (let i = 0; i < 2; i++) {
			const next = jest.fn();
			await guard(first, ["make_move", { move: "e2e4" }], next);
			expect(next).toHaveBeenCalledTimes(1);
		}

		const keys = await redis.keys("ratelimit:ws_event:*");
		expect(keys).toEqual(["ratelimit:ws_event:wallet:GWALLET:make_move"]);
		expect(await redis.pttl(keys[0])).toBeGreaterThan(0);

		const dropped = jest.fn();
		await guard(second, ["make_move", { move: "e7e5" }], dropped);
		expect(dropped).not.toHaveBeenCalled();
		expect(first.emit).not.toHaveBeenCalled();
		expect(second.emit).toHaveBeenCalledWith(
			"rate_limit_warning",
			expect.objectContaining({ retryAfterMs: expect.any(Number), action: "warn" })
		);

		timestamp += 5_000;
		const afterWindow = jest.fn();
		await guard(second, ["make_move", { move: "e7e5" }], afterWindow);
		expect(afterWindow).toHaveBeenCalledTimes(1);
	});

	test("falls back to the local sliding window when Redis fails", async () => {
		guard = createSocketEventGuard({
			redis,
			now: () => timestamp,
			limits: { make_move: { limit: 1, windowMs: 5_000 } },
		});
		const socket = mockEventSocket({ ip: "198.51.100.10" });
		jest.spyOn(redis, "eval").mockRejectedValue(new Error("Redis unavailable"));

		const first = jest.fn();
		await guard(socket, ["make_move", { move: "e2e4" }], first);
		expect(first).toHaveBeenCalledTimes(1);
		const dropped = jest.fn();
		await guard(socket, ["make_move", { move: "e7e5" }], dropped);
		expect(dropped).not.toHaveBeenCalled();

		timestamp += 5_000;
		const afterWindow = jest.fn();
		await guard(socket, ["make_move", { move: "e7e5" }], afterWindow);
		expect(afterWindow).toHaveBeenCalledTimes(1);
	});

	test("escalates sustained flooding from warning to mute and flood disconnect", async () => {
		const onFloodDisconnect = jest.fn();
		const onEventThrottled = jest.fn();
		guard = createSocketEventGuard({
			getRedis: () => null,
			now: () => timestamp,
			limits: { chat_message: { limit: 1, windowMs: 10_000 } },
			onFloodDisconnect,
			onEventThrottled,
		});
		const socket = mockEventSocket({ wallet: "GFLOOD" });

		const allowed = jest.fn();
		await guard(socket, ["send-chat", { message: "hello" }], allowed);
		expect(allowed).toHaveBeenCalledTimes(1);

		for (let i = 0; i < 9; i++) {
			const dropped = jest.fn();
			await guard(socket, ["send-chat", { message: "flood" }], dropped);
			expect(dropped).not.toHaveBeenCalled();
		}
		const warnings = socket.emit.mock.calls.filter(([name]) => name === "rate_limit_warning");
		expect(warnings[0][1]).toEqual(expect.objectContaining({ action: "warn" }));
		expect(warnings[2][1]).toEqual(
			expect.objectContaining({ action: "mute", reason: "sustained_flood" })
		);
		expect(warnings[3][1]).toEqual(
			expect.objectContaining({ action: "mute", reason: "event_muted", retryAfterMs: 60_000 })
		);
		expect(onFloodDisconnect).not.toHaveBeenCalled();

		const essential = jest.fn();
		await guard(socket, ["join-game", "GAME"], essential);
		expect(essential).toHaveBeenCalledTimes(1);

		const severe = jest.fn();
		await guard(socket, ["send-chat", { message: "more flood" }], severe);
		expect(severe).not.toHaveBeenCalled();
		const lastWarning = socket.emit.mock.calls
			.filter(([name]) => name === "rate_limit_warning")
			.at(-1)[1];
		expect(lastWarning).toEqual(
			expect.objectContaining({ action: "disconnect", reason: "flood_protection" })
		);
		expect(onEventThrottled).toHaveBeenCalledTimes(10);
		expect(onFloodDisconnect).toHaveBeenCalledTimes(1);
		expect(socket.conn.close).toHaveBeenCalledWith("flood_protection");
		expect(socket.disconnect).toHaveBeenCalledWith(true);
	});

	test("bounds fallback memory and sweeps expired buckets", async () => {
		guard = createSocketEventGuard({
			getRedis: () => null,
			now: () => timestamp,
			maxEntries: 2,
			maxPayloadBytes: 16 * 1024,
		});
		for (const ip of ["198.51.100.1", "198.51.100.2", "198.51.100.3"]) {
			await guard(mockEventSocket({ ip }), ["make_move", { move: "e2e4" }], jest.fn());
		}
		expect(guard.stats().localBuckets).toBeLessThanOrEqual(2);
		expect(guard.stats().identityStates).toBeLessThanOrEqual(2);

		timestamp += 60_000;
		guard.sweep();
		expect(guard.stats()).toEqual({ localBuckets: 0, identityStates: 0 });
	});
});

describe("Socket.IO event guard middleware integration", () => {
	let httpServer;
	let io;
	let guard;
	let client;

	afterEach(async () => {
		if (client) client.disconnect();
		client = null;
		if (guard) guard.close();
		guard = null;
		if (io) await new Promise((resolve) => io.close(resolve));
		io = null;
	});

	test("drops packets over 16KB before event validation and handlers run", async () => {
		httpServer = http.createServer();
		io = new Server(httpServer);
		guard = createSocketEventGuard({ getRedis: () => null, now: () => 1_000_000 });
		const handler = jest.fn();

		io.on("connection", (socket) => {
			socket.use(guard.forSocket(socket));
			socket.on("make-move", (payload, ack) => {
				handler(payload);
				if (typeof ack === "function") ack({ ok: true });
			});
		});

		await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
		const url = `http://127.0.0.1:${httpServer.address().port}`;
		client = Client(url, { reconnection: false });
		await new Promise((resolve, reject) => {
			client.on("connect", resolve);
			client.on("connect_error", reject);
		});

		const warningPromise = new Promise((resolve) => client.once("rate_limit_warning", resolve));
		client.emit("make-move", { gameCode: "OVERSIZED", padding: "x".repeat(17 * 1024) });
		const warning = await warningPromise;
		expect(warning).toEqual(
			expect.objectContaining({ reason: "payload_too_large", action: "drop", retryAfterMs: 0 })
		);
		expect(handler).not.toHaveBeenCalled();

		const acknowledgement = await new Promise((resolve, reject) => {
			client.emit("make-move", { gameCode: "SMALL" }, (response) => {
				if (response?.ok) resolve(response);
				else reject(new Error("small payload was not accepted"));
			});
		});
		expect(acknowledgement).toEqual({ ok: true });
		expect(handler).toHaveBeenCalledTimes(1);
	});
});
