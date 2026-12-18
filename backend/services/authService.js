const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const { Keypair } = require("@stellar/stellar-sdk");
const { getRedisConnection } = require("../config/redis");
const logger = require("../utils/logger");

const JWT_SECRET = process.env.JWT_SECRET || "dev-only-insecure-secret-change-me";
const JWT_EXPIRES_IN = process.env.JWT_ACCESS_EXPIRES_IN || process.env.JWT_EXPIRES_IN || "1h";
const CHALLENGE_TTL_SECONDS = 300;
const REFRESH_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;
const REFRESH_TOKEN_TYPE = "refresh";
const FAMILY_KEY_PREFIX = "chesster:auth:family:";
const WALLET_FAMILIES_KEY_PREFIX = "chesster:auth:wallet-families:";
const FAMILY_WRITE_ATTEMPTS = 5;

// Consume before validating anything else. One Redis operation ensures that
// simultaneous verification requests on different servers cannot reuse it.
const CONSUME_CHALLENGE = `
local challenge = redis.call('GET', KEYS[1])
if challenge then redis.call('DEL', KEYS[1]) end
return challenge
`;

class AuthError extends Error {
	constructor(message, status = 401) {
		super(message);
		this.name = "AuthError";
		this.status = status;
	}
}

function sha256(value) {
	return crypto.createHash("sha256").update(String(value)).digest("hex");
}

/** Stellar wallet sign in with shared, single-use, origin-bound challenges. */
class AuthService {
	constructor(options = {}) {
		this.getRedis = options.getRedis ?? getRedisConnection;
		this._now = options.now ?? Date.now;
		this.logger = options.logger ?? logger;
		this.allowedOrigins = options.allowedOrigins ?? (
			process.env.AUTH_ALLOWED_ORIGINS || process.env.CORS_ORIGIN ||
			(process.env.NODE_ENV === "production" ? "" : "http://localhost:3090")
		).split(",").map((origin) => origin.trim()).filter((origin) => origin && origin !== "*");
	}

	async _redis() {
		const redis = await this.getRedis();
		if (!redis) {
			throw new AuthError("Authentication store unavailable, please try again later", 503);
		}
		return redis;
	}

	familyKey(familyId) {
		return `${FAMILY_KEY_PREFIX}${familyId}`;
	}

	walletFamiliesKey(address) {
		return `${WALLET_FAMILIES_KEY_PREFIX}${address}`;
	}

	_binding(origin, uri = origin) {
		let originUrl;
		let clientUrl;
		try {
			originUrl = new URL(origin);
			clientUrl = new URL(uri);
		} catch {
			throw new Error("Invalid authentication origin or URI");
		}
		if (
			!["http:", "https:"].includes(originUrl.protocol) ||
			origin !== originUrl.origin ||
			!this.allowedOrigins.includes(origin) ||
			clientUrl.origin !== origin || clientUrl.username || clientUrl.password
		) {
			throw new Error("Authentication origin is not allowed");
		}
		return { origin, domain: originUrl.host, uri: clientUrl.href };
	}

	_message(challenge) {
		const statement = challenge.purpose === "delete-account"
			? "Authorize account deletion on Chesster."
			: "Sign in to Chesster.";
		return `${challenge.domain} wants you to sign in with your Stellar account:\n${challenge.address}\n\n${statement}\n\nURI: ${challenge.uri}\nVersion: 1\nNonce: ${challenge.nonce}\nIssued At: ${challenge.issuedAt}\nExpiration Time: ${challenge.expirationTime}`;
	}

	async generateAuthNonce(address, options = {}) {
		try {
			Keypair.fromPublicKey(address);
		} catch {
			throw new Error("Invalid Stellar wallet address");
		}
		const purpose = options.purpose ?? "login";
		if (!["login", "delete-account"].includes(purpose)) {
			throw new Error("Unsupported authentication challenge purpose");
		}
		const binding = this._binding(options.origin ?? this.allowedOrigins[0], options.uri);
		const now = this._now();
		const challenge = {
			address,
			...binding,
			purpose,
			nonce: crypto.randomBytes(32).toString("hex"),
			issuedAt: new Date(now).toISOString(),
			expirationTime: new Date(now + CHALLENGE_TTL_SECONDS * 1000).toISOString(),
		};
		const redis = await this._redis();
		await redis.set(`auth:nonce:${address}`, JSON.stringify(challenge), "EX", CHALLENGE_TTL_SECONDS);
		return { ...challenge, message: this._message(challenge) };
	}

	/** Legacy challenge route retains its message response and deletion purpose. */
	async createChallenge(address, purpose = "login", options = {}) {
		return (await this.generateAuthNonce(address, { ...options, purpose })).message;
	}

	async verifySIWSSignature(address, message, signature, options = {}) {
		const redis = await this._redis();
		const raw = await redis.eval(CONSUME_CHALLENGE, 1, `auth:nonce:${address}`);
		if (!raw) throw new Error("Invalid or expired authentication nonce");
		const challenge = JSON.parse(raw);
		const binding = this._binding(options.origin ?? this.allowedOrigins[0], options.uri ?? challenge.uri);
		if (binding.origin !== challenge.origin || binding.domain !== challenge.domain || binding.uri !== challenge.uri) {
			throw new Error("Authentication domain or URI mismatch");
		}
		if (challenge.address !== address || challenge.purpose !== (options.purpose ?? "login")) {
			throw new Error("Authentication challenge purpose or address mismatch");
		}
		const issuedAt = Date.parse(challenge.issuedAt);
		const expiration = Date.parse(challenge.expirationTime);
		const now = this._now();
		if (!Number.isFinite(issuedAt) || !Number.isFinite(expiration) || issuedAt > now ||
			expiration - issuedAt !== CHALLENGE_TTL_SECONDS * 1000 || now >= expiration) {
			throw new Error("Authentication challenge expired or invalid");
		}
		const expected = this._message(challenge);
		if ((options.requireMessage && typeof message !== "string") || (message !== undefined && message !== expected)) {
			throw new Error("Authentication challenge message mismatch");
		}
		const encoding = options.signatureEncoding ?? "hex";
		if (typeof signature !== "string" ||
			(encoding === "hex" ? !/^[0-9a-f]{128}$/i.test(signature) :
				encoding !== "base64" || !/^[A-Za-z0-9+/]{86}==$/.test(signature))) {
			throw new Error("Invalid signature encoding");
		}
		let valid = false;
		try {
			valid = Keypair.fromPublicKey(address).verify(Buffer.from(expected, "utf8"), Buffer.from(signature, encoding));
		} catch {
			valid = false;
		}
		if (!valid) throw new Error("Cryptographic signature verification failed");
		return true;
	}

	async verifySignature(address, signature, expectedPurpose = "login", options = {}) {
		return this.verifySIWSSignature(address, undefined, signature, {
			...options, purpose: expectedPurpose, signatureEncoding: "base64",
		});
	}

	issueToken(address, ipSubnet = null, options = {}) {
		if (process.env.NODE_ENV === "production" && !process.env.JWT_SECRET) {
			throw new Error("JWT_SECRET must be configured for authentication");
		}
		const payload = { sub: address, address, ...(ipSubnet && { ipSubnet }) };
		if (options.familyId) payload.familyId = options.familyId;
		return jwt.sign(payload, JWT_SECRET, {
			expiresIn: JWT_EXPIRES_IN,
			jwtid: crypto.randomUUID(),
		});
	}

	issueRefreshToken(address, familyId, jti = crypto.randomUUID()) {
		return jwt.sign(
			{ sub: address, address, type: REFRESH_TOKEN_TYPE, familyId },
			JWT_SECRET,
			{ expiresIn: REFRESH_TOKEN_TTL_SECONDS, jwtid: jti },
		);
	}

	tokenExpiresInSeconds(token) {
		const decoded = jwt.decode(token);
		if (!decoded?.exp) return 3600;
		return Math.max(0, decoded.exp - Math.floor(Date.now() / 1000));
	}

	async createSessionTokens(address, ipSubnet = null) {
		const familyId = `fam_${crypto.randomUUID()}`;
		const token = this.issueToken(address, ipSubnet, { familyId });
		const refreshToken = this.issueRefreshToken(address, familyId);
		const refreshJti = jwt.decode(refreshToken)?.jti;
		if (!refreshJti) throw new AuthError("Failed to issue refresh token", 500);

		const family = {
			walletAddress: address,
			activeJtiHash: sha256(refreshJti),
			usedJtiHashes: [],
			revoked: false,
		};
		const redis = await this._redis();
		await redis.set(
			this.familyKey(familyId),
			JSON.stringify(family),
			"EX",
			REFRESH_TOKEN_TTL_SECONDS,
		);
		if (typeof redis.sadd === "function") {
			await redis.sadd(this.walletFamiliesKey(address), familyId);
		}
		if (typeof redis.expire === "function") {
			await redis.expire(this.walletFamiliesKey(address), REFRESH_TOKEN_TTL_SECONDS);
		}

		return {
			token,
			refreshToken,
			familyId,
			expiresIn: this.tokenExpiresInSeconds(token),
			refreshExpiresIn: REFRESH_TOKEN_TTL_SECONDS,
		};
	}

	async _unwatch(redis) {
		if (typeof redis.unwatch === "function") {
			try {
				await redis.unwatch();
			} catch {
				// The transaction may already have cleared the watched keys.
			}
		}
	}

	async _rotateFamilyState(redis, familyId, walletAddress, presentedHash, newHash) {
		const key = this.familyKey(familyId);
		if (typeof redis.watch !== "function" || typeof redis.multi !== "function") {
			const raw = await redis.get(key);
			if (!raw) return "missing";
			let family;
			try {
				family = JSON.parse(raw);
			} catch {
				return "invalid";
			}
			if (!family || family.walletAddress !== walletAddress) return "invalid";
			if (family.revoked) return "revoked";
			const used = Array.isArray(family.usedJtiHashes) ? family.usedJtiHashes : [];
			if (used.includes(presentedHash)) {
				await redis.set(
					key,
					JSON.stringify({ ...family, usedJtiHashes: used, revoked: true }),
					"EX",
					REFRESH_TOKEN_TTL_SECONDS,
				);
				return "reused";
			}
			if (family.activeJtiHash !== presentedHash) return "invalid";
			await redis.set(
				key,
				JSON.stringify({
					...family,
					activeJtiHash: newHash,
					usedJtiHashes: [...used, presentedHash],
					revoked: false,
				}),
				"EX",
				REFRESH_TOKEN_TTL_SECONDS,
			);
			return "rotated";
		}

		for (let attempt = 0; attempt < FAMILY_WRITE_ATTEMPTS; attempt += 1) {
			await redis.watch(key);
			try {
				const raw = await redis.get(key);
				if (!raw) return "missing";
				let family;
				try {
					family = JSON.parse(raw);
				} catch {
					return "invalid";
				}
				if (!family || family.walletAddress !== walletAddress) return "invalid";
				if (family.revoked) return "revoked";

				const used = Array.isArray(family.usedJtiHashes) ? family.usedJtiHashes : [];
				let outcome;
				let nextFamily;
				if (used.includes(presentedHash)) {
					outcome = "reused";
					nextFamily = { ...family, usedJtiHashes: used, revoked: true };
				} else if (family.activeJtiHash !== presentedHash) {
					return "invalid";
				} else {
					outcome = "rotated";
					nextFamily = {
						...family,
						activeJtiHash: newHash,
						usedJtiHashes: [...used, presentedHash],
						revoked: false,
					};
				}

				const transaction = redis.multi();
				transaction.set(
					key,
					JSON.stringify(nextFamily),
					"EX",
					REFRESH_TOKEN_TTL_SECONDS,
				);
				const result = await transaction.exec();
				if (result !== null) return outcome;
			} finally {
				await this._unwatch(redis);
			}
		}
		throw new AuthError("Refresh session changed concurrently; please retry", 401);
	}

	async rotateRefreshToken(rawToken, options = {}) {
		if (typeof rawToken !== "string" || !rawToken.trim()) {
			throw new AuthError("Refresh token is required", 401);
		}
		let decoded;
		try {
			decoded = jwt.verify(rawToken, JWT_SECRET);
		} catch {
			throw new AuthError("Invalid or expired refresh token", 401);
		}
		const walletAddress = decoded.address || decoded.sub;
		if (
			decoded.type !== REFRESH_TOKEN_TYPE ||
			!decoded.familyId ||
			!decoded.jti ||
			!walletAddress
		) {
			throw new AuthError("Invalid refresh token", 401);
		}

		const redis = await this._redis();
		const newJti = crypto.randomUUID();
		const outcome = await this._rotateFamilyState(
			redis,
			decoded.familyId,
			walletAddress,
			sha256(decoded.jti),
			sha256(newJti),
		);
		if (outcome === "reused") {
			this.logger.warn("SECURITY_TOKEN_REUSE_DETECTED", {
				familyId: decoded.familyId,
				wallet: walletAddress,
			});
			throw new AuthError("Token reuse detected; session revoked", 401);
		}
		if (outcome === "revoked") throw new AuthError("Session family revoked", 401);
		if (outcome === "missing") throw new AuthError("Session family not found", 401);
		if (outcome !== "rotated") throw new AuthError("Invalid refresh token", 401);

		const token = this.issueToken(
			walletAddress,
			options.ipSubnet ?? decoded.ipSubnet ?? null,
			{ familyId: decoded.familyId },
		);
		const refreshToken = this.issueRefreshToken(walletAddress, decoded.familyId, newJti);
		return {
			token,
			refreshToken,
			familyId: decoded.familyId,
			expiresIn: this.tokenExpiresInSeconds(token),
			refreshExpiresIn: REFRESH_TOKEN_TTL_SECONDS,
		};
	}

	async _revokeFamily(redis, familyId) {
		const key = this.familyKey(familyId);
		if (typeof redis.watch !== "function" || typeof redis.multi !== "function") {
			const raw = await redis.get(key);
			if (!raw) return false;
			let family;
			try {
				family = JSON.parse(raw);
			} catch {
				return false;
			}
			if (family.revoked) return false;
			await redis.set(
				key,
				JSON.stringify({ ...family, revoked: true }),
				"EX",
				REFRESH_TOKEN_TTL_SECONDS,
			);
			return true;
		}

		for (let attempt = 0; attempt < FAMILY_WRITE_ATTEMPTS; attempt += 1) {
			await redis.watch(key);
			try {
				const raw = await redis.get(key);
				if (!raw) return false;
				let family;
				try {
					family = JSON.parse(raw);
				} catch {
					return false;
				}
				if (family.revoked) return false;
				const transaction = redis.multi();
				transaction.set(
					key,
					JSON.stringify({ ...family, revoked: true }),
					"EX",
					REFRESH_TOKEN_TTL_SECONDS,
				);
				const result = await transaction.exec();
				if (result !== null) return true;
			} finally {
				await this._unwatch(redis);
			}
		}
		throw new AuthError("Session family changed concurrently; please retry", 401);
	}

	async revokeTokenFamily(familyId) {
		const redis = await this._redis();
		return this._revokeFamily(redis, familyId);
	}

	async revokeAllUserFamilies(walletAddress) {
		if (!walletAddress) throw new AuthError("Wallet address is required", 400);
		const redis = await this._redis();
		const familyIds = new Set();
		const indexKey = this.walletFamiliesKey(walletAddress);
		if (typeof redis.smembers === "function") {
			for (const familyId of await redis.smembers(indexKey)) familyIds.add(familyId);
		}

		if (familyIds.size === 0 && typeof redis.scan === "function") {
			let cursor = "0";
			do {
				const [nextCursor, keys] = await redis.scan(
					cursor,
					"MATCH",
					`${FAMILY_KEY_PREFIX}*`,
					"COUNT",
					100,
				);
				cursor = String(nextCursor);
				for (const key of keys) {
					if (!key.startsWith(FAMILY_KEY_PREFIX)) continue;
					const raw = await redis.get(key);
					if (!raw) continue;
					try {
						if (JSON.parse(raw).walletAddress === walletAddress) {
							familyIds.add(key.slice(FAMILY_KEY_PREFIX.length));
						}
					} catch {
						// Ignore malformed family records during wallet cleanup.
					}
				}
			} while (cursor !== "0");
		}

		let revokedCount = 0;
		for (const familyId of familyIds) {
			const raw = await redis.get(this.familyKey(familyId));
			if (!raw) continue;
			let family;
			try {
				family = JSON.parse(raw);
			} catch {
				continue;
			}
			if (family.walletAddress !== walletAddress) continue;
			if (await this._revokeFamily(redis, familyId)) revokedCount += 1;
		}
		if (familyIds.size > 0 && typeof redis.del === "function") {
			await redis.del(indexKey);
		}
		return revokedCount;
	}

	async isTokenFamilyRevoked(familyId) {
		if (!familyId) return false;
		const redis = await this._redis();
		const raw = await redis.get(this.familyKey(familyId));
		if (!raw) return true;
		try {
			return Boolean(JSON.parse(raw).revoked);
		} catch {
			return true;
		}
	}

	verifyToken(token) {
		return jwt.verify(token, JWT_SECRET);
	}
}

module.exports = new AuthService();
module.exports.AuthService = AuthService;
module.exports.AuthError = AuthError;
module.exports.JWT_SECRET = JWT_SECRET;
module.exports.CHALLENGE_TTL_SECONDS = CHALLENGE_TTL_SECONDS;
module.exports.REFRESH_TOKEN_TTL_SECONDS = REFRESH_TOKEN_TTL_SECONDS;
