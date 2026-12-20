const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const Redis = require("ioredis-mock");
const { requireAuth, optionalAuth } = require("../middleware/authMiddleware");
const sessionService = require("../services/sessionService");
const authService = require("../services/authService");
const { AuthService, REFRESH_TOKEN_TTL_SECONDS } = authService;

const JWT_SECRET = process.env.JWT_SECRET || "dev-only-insecure-secret-change-me";
const sha256 = (value) => crypto.createHash("sha256").update(String(value)).digest("hex");

describe("authMiddleware - Session Token Rotation & IP Binding", () => {
	let mockReq, mockRes, mockNext;

	beforeEach(() => {
		sessionService.resetLocalState();
		mockRes = {
			status: jest.fn().mockReturnThis(),
			json: jest.fn().mockReturnThis(),
		};
		mockNext = jest.fn();
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	describe("requireAuth - JTI Blacklist Validation", () => {
		test("rejects blacklisted JTI with 401", async () => {
			const address = "GPLAYER1";
			const jti = "blacklisted-jti";
			const token = jwt.sign(
				{ address, sub: address },
				JWT_SECRET,
				{ jwtid: jti, expiresIn: "7d" },
			);

			// Manually blacklist the JTI
			await sessionService.rotateSession(address, "new-jti", "192.168.1", 604800);
			// Now rotate again to blacklist the new-jti, and set jti as active initially
			sessionService.activeJti.set(address, jti);
			// Then rotate to create a scenario where jti is blacklisted
			await sessionService.rotateSession(address, "another-jti", "192.168.1", 604800);

			mockReq = {
				headers: {
					authorization: `Bearer ${token}`,
				},
				socket: {
					remoteAddress: "192.168.1.100",
				},
			};

			await requireAuth(mockReq, mockRes, mockNext);

			expect(mockRes.status).toHaveBeenCalledWith(401);
			expect(mockNext).not.toHaveBeenCalled();
		});

		test("accepts valid non-blacklisted JTI", async () => {
			const address = "GPLAYER2";
			const jti = "valid-jti";
			const token = jwt.sign(
				{ address, sub: address },
				JWT_SECRET,
				{ jwtid: jti, expiresIn: "7d" },
			);

			mockReq = {
				headers: {
					authorization: `Bearer ${token}`,
				},
				socket: {
					remoteAddress: "192.168.1.100",
				},
			};

			await requireAuth(mockReq, mockRes, mockNext);

			expect(mockNext).toHaveBeenCalled();
			expect(mockRes.status).not.toHaveBeenCalled();
			expect(mockReq.user.address).toBe(address);
		});
	});

	describe("requireAuth - IP Subnet Binding Validation", () => {
		test("accepts request from same IP subnet as token binding", async () => {
			const address = "GPLAYER3";
			const ipSubnet = "192.168.1";
			const token = jwt.sign(
				{ address, sub: address, ipSubnet },
				JWT_SECRET,
				{ jwtid: jwt.sign({ x: 1 }, JWT_SECRET).split(".")[2], expiresIn: "7d" },
			);

			mockReq = {
				headers: {
					authorization: `Bearer ${token}`,
				},
				socket: {
					remoteAddress: "192.168.1.100",
				},
			};

			await requireAuth(mockReq, mockRes, mockNext);

			expect(mockNext).toHaveBeenCalled();
			expect(mockRes.status).not.toHaveBeenCalled();
		});

		test("rejects request from different IP subnet with 401", async () => {
			const address = "GPLAYER4";
			const boundIpSubnet = "192.168.1";
			const token = jwt.sign(
				{ address, sub: address, ipSubnet: boundIpSubnet },
				JWT_SECRET,
				{ jwtid: "test-jti", expiresIn: "7d" },
			);

			mockReq = {
				headers: {
					authorization: `Bearer ${token}`,
				},
				socket: {
					remoteAddress: "192.168.2.100", // Different subnet
				},
			};

			await requireAuth(mockReq, mockRes, mockNext);

			expect(mockRes.status).toHaveBeenCalledWith(401);
			expect(mockRes.json).toHaveBeenCalledWith({
				success: false,
				error: "Session IP mismatch - please re-authenticate",
			});
			expect(mockNext).not.toHaveBeenCalled();
		});

		test("allows localhost bypass for testing", async () => {
			const address = "GPLAYER5";
			const boundIpSubnet = "127.0.0"; // localhost subnet
			const token = jwt.sign(
				{ address, sub: address, ipSubnet: boundIpSubnet },
				JWT_SECRET,
				{ jwtid: "test-jti", expiresIn: "7d" },
			);

			mockReq = {
				headers: {
					authorization: `Bearer ${token}`,
				},
				socket: {
					remoteAddress: "127.0.0.1",
				},
			};

			await requireAuth(mockReq, mockRes, mockNext);

			expect(mockNext).toHaveBeenCalled();
			expect(mockRes.status).not.toHaveBeenCalled();
		});

		test("works with X-Forwarded-For header for IP extraction", async () => {
			const address = "GPLAYER6";
			const ipSubnet = "203.0.113";
			const token = jwt.sign(
				{ address, sub: address, ipSubnet },
				JWT_SECRET,
				{ jwtid: "test-jti", expiresIn: "7d" },
			);

			mockReq = {
				headers: {
					authorization: `Bearer ${token}`,
					"x-forwarded-for": "203.0.113.100, 192.0.2.1",
				},
			};

			await requireAuth(mockReq, mockRes, mockNext);

			expect(mockNext).toHaveBeenCalled();
			expect(mockRes.status).not.toHaveBeenCalled();
		});

		test("rejects on X-Forwarded-For IP mismatch", async () => {
			const address = "GPLAYER7";
			const boundIpSubnet = "203.0.113";
			const token = jwt.sign(
				{ address, sub: address, ipSubnet: boundIpSubnet },
				JWT_SECRET,
				{ jwtid: "test-jti", expiresIn: "7d" },
			);

			mockReq = {
				headers: {
					authorization: `Bearer ${token}`,
					"x-forwarded-for": "198.51.100.50, 192.0.2.1", // Different subnet
				},
			};

			await requireAuth(mockReq, mockRes, mockNext);

			expect(mockRes.status).toHaveBeenCalledWith(401);
			expect(mockNext).not.toHaveBeenCalled();
		});

		test("allows request without IP binding (null ipSubnet)", async () => {
			const address = "GPLAYER8";
			const token = jwt.sign(
				{ address, sub: address }, // No ipSubnet claim
				JWT_SECRET,
				{ jwtid: "test-jti", expiresIn: "7d" },
			);

			mockReq = {
				headers: {
					authorization: `Bearer ${token}`,
				},
				socket: {
					remoteAddress: "any.ip.address.here",
				},
			};

			await requireAuth(mockReq, mockRes, mockNext);

			expect(mockNext).toHaveBeenCalled();
			expect(mockRes.status).not.toHaveBeenCalled();
		});
	});

	describe("requireAuth - Combined Validation", () => {
		test("validates both JTI blacklist and IP binding", async () => {
			const address = "GPLAYER9";
			const ipSubnet = "192.168.1";
			const token = jwt.sign(
				{ address, sub: address, ipSubnet },
				JWT_SECRET,
				{ jwtid: "test-jti", expiresIn: "7d" },
			);

			mockReq = {
				headers: {
					authorization: `Bearer ${token}`,
				},
				socket: {
					remoteAddress: "192.168.1.100",
				},
			};

			// First request should succeed
			await requireAuth(mockReq, mockRes, mockNext);
			expect(mockNext).toHaveBeenCalled();

			// Reset mocks
			mockNext.mockClear();
			mockRes.status.mockClear();
			mockRes.json.mockClear();

			// Second request with different IP should fail
			mockReq.socket.remoteAddress = "192.168.2.100";
			await requireAuth(mockReq, mockRes, mockNext);

			expect(mockRes.status).toHaveBeenCalledWith(401);
			expect(mockNext).not.toHaveBeenCalled();
		});
	});

	describe("optionalAuth - IP Binding Validation", () => {
		test("does not attach user on IP mismatch", async () => {
			const address = "GPLAYER10";
			const boundIpSubnet = "192.168.1";
			const token = jwt.sign(
				{ address, sub: address, ipSubnet: boundIpSubnet },
				JWT_SECRET,
				{ jwtid: "test-jti", expiresIn: "7d" },
			);

			mockReq = {
				headers: {
					authorization: `Bearer ${token}`,
				},
				socket: {
					remoteAddress: "192.168.2.100", // Different subnet
				},
			};

			await optionalAuth(mockReq, mockRes, mockNext);

			expect(mockNext).toHaveBeenCalled();
			expect(mockReq.user).toBeUndefined();
		});

		test("attaches user on IP match for optional auth", async () => {
			const address = "GPLAYER11";
			const ipSubnet = "192.168.1";
			const token = jwt.sign(
				{ address, sub: address, ipSubnet },
				JWT_SECRET,
				{ jwtid: "test-jti", expiresIn: "7d" },
			);

			mockReq = {
				headers: {
					authorization: `Bearer ${token}`,
				},
				socket: {
					remoteAddress: "192.168.1.100",
				},
			};

			await optionalAuth(mockReq, mockRes, mockNext);

			expect(mockNext).toHaveBeenCalled();
			expect(mockReq.user.address).toBe(address);
		});

		test("ignores missing or malformed auth on optional auth", async () => {
			mockReq = {
				headers: {},
			};

			await optionalAuth(mockReq, mockRes, mockNext);

			expect(mockNext).toHaveBeenCalled();
			expect(mockReq.user).toBeUndefined();
		});
	});

	describe("Edge Cases", () => {
		test("handles missing Bearer token gracefully", async () => {
			mockReq = {
				headers: {
					authorization: "Invalid",
				},
			};

			await requireAuth(mockReq, mockRes, mockNext);

			expect(mockRes.status).toHaveBeenCalledWith(401);
			expect(mockRes.json).toHaveBeenCalledWith({
				success: false,
				error: "Missing or malformed Authorization header",
			});
		});

		test("handles expired token", async () => {
			const address = "GPLAYER12";
			const token = jwt.sign(
				{ address, sub: address },
				JWT_SECRET,
				{ jwtid: "test-jti", expiresIn: "0s" }, // Already expired
			);

			// Give it a moment for the token to definitely be expired
			await new Promise((resolve) => setTimeout(resolve, 100));

			mockReq = {
				headers: {
					authorization: `Bearer ${token}`,
				},
			};

			await requireAuth(mockReq, mockRes, mockNext);

			expect(mockRes.status).toHaveBeenCalledWith(401);
			expect(mockRes.json).toHaveBeenCalledWith({
				success: false,
				error: "Token expired",
			});
		});

		test("handles missing Authorization header", async () => {
			mockReq = {
				headers: {},
			};

			await requireAuth(mockReq, mockRes, mockNext);

			expect(mockRes.status).toHaveBeenCalledWith(401);
			expect(mockRes.json).toHaveBeenCalledWith({
				success: false,
				error: "Missing or malformed Authorization header",
			});
		});
	});

	describe("requireAuth - token family revocation", () => {
		test("rejects refresh tokens presented as access tokens", async () => {
			const address = "GREFRESHASACCESS";
			const token = jwt.sign(
				{ address, sub: address, type: "refresh", familyId: "fam_refresh" },
				JWT_SECRET,
				{ jwtid: "refresh-token-jti", expiresIn: "7d" },
			);

			mockReq = { headers: { authorization: `Bearer ${token}` } };
			await requireAuth(mockReq, mockRes, mockNext);

			expect(mockRes.status).toHaveBeenCalledWith(401);
			expect(mockRes.json).toHaveBeenCalledWith({ success: false, error: "Invalid token" });
			expect(mockNext).not.toHaveBeenCalled();
		});

		test("rejects an access token from a revoked token family", async () => {
			jest.spyOn(authService, "isTokenFamilyRevoked").mockResolvedValue(true);
			const address = "GFAMILYREVOKED";
			const token = jwt.sign(
				{ address, sub: address, familyId: "fam_revoked" },
				JWT_SECRET,
				{ jwtid: "family-access-jti", expiresIn: "1h" },
			);

			mockReq = { headers: { authorization: `Bearer ${token}` } };
			await requireAuth(mockReq, mockRes, mockNext);

			expect(mockRes.status).toHaveBeenCalledWith(401);
			expect(mockRes.json).toHaveBeenCalledWith({ success: false, error: "Session revoked" });
			expect(mockNext).not.toHaveBeenCalled();
		});
	});
});

describe("AuthService - refresh token family rotation", () => {
	let redis;
	let service;
	let logger;
	const wallet = "GWALLET_REFRESH";

	beforeEach(async () => {
		redis = new Redis();
		await redis.flushall();
		logger = { warn: jest.fn(), info: jest.fn(), error: jest.fn() };
		service = new AuthService({ getRedis: async () => redis, logger });
	});

	afterEach(() => redis.disconnect());

	test("rotates a refresh token and persists only SHA-256 JTI hashes", async () => {
		const initial = await service.createSessionTokens(wallet);
		const key = `chesster:auth:family:${initial.familyId}`;
		const initialRaw = await redis.get(key);
		const initialJti = jwt.decode(initial.refreshToken).jti;
		let family = JSON.parse(initialRaw);

		expect(family).toEqual({
			walletAddress: wallet,
			activeJtiHash: sha256(initialJti),
			usedJtiHashes: [],
			revoked: false,
		});
		expect(initialRaw).not.toContain(initial.refreshToken);
		expect(initialRaw).not.toContain(initialJti);
		expect(await redis.ttl(key)).toBe(REFRESH_TOKEN_TTL_SECONDS);
		expect(service.verifyToken(initial.token).familyId).toBe(initial.familyId);

		const rotated = await service.rotateRefreshToken(initial.refreshToken);
		const rotatedJti = jwt.decode(rotated.refreshToken).jti;
		family = JSON.parse(await redis.get(key));

		expect(rotated.familyId).toBe(initial.familyId);
		expect(rotated.refreshToken).not.toBe(initial.refreshToken);
		expect(rotated.token).not.toBe(initial.token);
		expect(service.verifyToken(rotated.token)).toMatchObject({
			address: wallet,
			familyId: initial.familyId,
		});
		expect(family.usedJtiHashes).toEqual([sha256(initialJti)]);
		expect(family.activeJtiHash).toBe(sha256(rotatedJti));
		expect(family.activeJtiHash).not.toBe(rotatedJti);
		expect(family.revoked).toBe(false);
		expect(await redis.ttl(key)).toBe(REFRESH_TOKEN_TTL_SECONDS);
	});

	test("revokes the entire family when a rotated refresh token is replayed", async () => {
		const initial = await service.createSessionTokens(wallet);
		const attackerRotated = await service.rotateRefreshToken(initial.refreshToken);

		await expect(service.rotateRefreshToken(initial.refreshToken)).rejects.toMatchObject({
			status: 401,
			message: "Token reuse detected; session revoked",
		});
		expect(logger.warn).toHaveBeenCalledWith("SECURITY_TOKEN_REUSE_DETECTED", {
			familyId: initial.familyId,
			wallet,
		});
		const family = JSON.parse(
			await redis.get(`chesster:auth:family:${initial.familyId}`),
		);
		expect(family.revoked).toBe(true);
		expect(await service.isTokenFamilyRevoked(initial.familyId)).toBe(true);

		await expect(service.rotateRefreshToken(attackerRotated.refreshToken)).rejects.toMatchObject({
			status: 401,
			message: "Session family revoked",
		});
	});

	test("revokes all token families for one wallet without affecting another wallet", async () => {
		const otherWallet = "GOTHER_REFRESH";
		const first = await service.createSessionTokens(wallet);
		const second = await service.createSessionTokens(wallet);
		const other = await service.createSessionTokens(otherWallet);

		await expect(service.revokeAllUserFamilies(wallet)).resolves.toBe(2);
		expect(await service.isTokenFamilyRevoked(first.familyId)).toBe(true);
		expect(await service.isTokenFamilyRevoked(second.familyId)).toBe(true);
		expect(await service.isTokenFamilyRevoked(other.familyId)).toBe(false);
		await expect(service.rotateRefreshToken(other.refreshToken)).resolves.toMatchObject({
			familyId: other.familyId,
		});
	});
});

describe("UserSession persistence schema (Issue #903)", () => {
	const fs = require("node:fs");
	const path = require("node:path");
	const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8").replace(/\r\n/g, "\n");
	const prismaSchema = read("prisma/schema.prisma");
	const migration = read("database/migrations/041_create_user_sessions.sql");
	const model = prismaSchema.match(/model UserSession \{[\s\S]*?\n\}/)[0];

	test("declares the model, its relation and the lookup indexes", () => {
		for (const column of ["id", "user_id", "family_id", "token_hash", "expires_at", "revoked_at", "revoked_reason", "created_at"]) {
			expect(model).toMatch(new RegExp(`\\n\\s+${column}\\s`));
		}
		expect(model).toMatch(/token_hash\s+String\s+@unique/);
		expect(model).toMatch(/onDelete: Cascade/);
		expect(model).toContain("@@index([family_id]");
		expect(model).toContain("@@index([user_id, revoked_at]");
		expect(prismaSchema).toMatch(/sessions\s+UserSession\[\]/);
	});

	test("migration matches the model and keeps the table closed to clients", () => {
		expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS user_sessions/);
		expect(migration).toMatch(/REFERENCES users\(id\) ON DELETE CASCADE/);
		expect(migration).toContain("user_sessions_token_hash_key");
		expect(migration).toContain("idx_user_sessions_family_id");
		expect(migration).toContain("idx_user_sessions_user_revoked");
		expect(migration).toContain("ENABLE ROW LEVEL SECURITY");
	});
});
