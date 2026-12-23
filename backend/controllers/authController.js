const authService = require("../services/authService");
const sessionService = require("../services/sessionService");
const userModel = require("../models/userModel");
const leaderboardService = require("../services/leaderboardService");
const { getIpSubnetFromRequest } = require("../utils/ipUtils");
const { readCookies } = require("../middleware/csrfMiddleware");
const jwt = require("jsonwebtoken");
const { z } = require("zod");

const REFRESH_COOKIE_NAME = "chesster_refresh_token";
const REFRESH_COOKIE_PATH = "/api/auth";
const RESERVED_USERNAMES = new Set([
	"admin", "administrator", "chesster", "moderator", "official", "support", "system",
]);

function sanitizeBio(value) {
	return value.replace(/<[^>]*>/g, "").replace(/[\u0000-\u001F\u007F]/g, "").trim();
}

const updateProfileSchema = z.object({
	username: z.string().trim().min(3).max(32).regex(/^[a-zA-Z0-9_.-]+$/)
		.refine((value) => !RESERVED_USERNAMES.has(value.toLowerCase()), "Username is reserved")
		.optional(),
	avatar_url: z.string().url().max(2048).optional().nullable(),
	bio: z.string().trim().max(280).transform(sanitizeBio).optional().nullable(),
	country: z.string().trim().transform((value) => value.toUpperCase())
		.refine((value) => /^[A-Z]{2}$/.test(value), "Country must be an ISO 3166-1 alpha-2 code")
		.optional().nullable(),
}).strict();

function refreshCookieHeader(value, maxAge) {
	const isProd = process.env.NODE_ENV === "production";
	const parts = [
		`${REFRESH_COOKIE_NAME}=${encodeURIComponent(value)}`,
		`Path=${REFRESH_COOKIE_PATH}`,
		"HttpOnly",
		`Max-Age=${maxAge}`,
		`SameSite=${isProd ? "None" : "Lax"}`,
	];
	if (isProd) parts.push("Secure");
	return parts.join("; ");
}

function appendRefreshCookie(res, value, maxAge = authService.REFRESH_TOKEN_TTL_SECONDS) {
	const cookie = refreshCookieHeader(value, maxAge);
	if (typeof res.append === "function") res.append("Set-Cookie", cookie);
	else res.setHeader("Set-Cookie", cookie);
}

function readRefreshToken(req) {
	let cookies = {};
	try {
		cookies = readCookies(req.headers?.cookie || "");
	} catch {
		cookies = {};
	}
	const body = req.body || {};
	return cookies[REFRESH_COOKIE_NAME] || body.refreshToken || body.refresh_token || null;
}

function challengeBinding(req, uri) {
	// Validate in the service, after consuming a verification nonce. Missing
	// browser origins must never fall back to the service's trusted default.
	const origin = req.get("origin") || "null";
	return { origin, uri };
}

/**
 * Attach leaderboard rank and percentile (Issue #642) to a profile. Failures
 * degrade to nulls so the profile endpoint never breaks on ranking issues.
 */
async function withPercentile(profile, address) {
	try {
		const { rank, percentile } = await leaderboardService.getPlayerRankAndPercentile(address);
		return { ...profile, rank, percentile };
	} catch (err) {
		return { ...profile, rank: null, percentile: null };
	}
}

class AuthController {
	/** GET /api/auth/nonce?address=G...&uri=https://allowed.example/path */
	async generateNonce(req, res) {
		try {
			const data = await authService.generateAuthNonce(req.query.address, {
				...challengeBinding(req, req.query.uri), purpose: req.query.purpose ?? "login",
			});
			res.set("Cache-Control", "no-store");
			res.json({ success: true, data });
		} catch (error) {
			res.status(error.status || 400).json({ success: false, error: error.message });
		}
	}

	/** POST /api/auth/verify uses SEP-0043 HEX signatures by default. */
	async verify(req, res) {
		return authController._login(req, res, true);
	}

	/**
	 * POST /api/auth/challenge { address }
	 * Returns a one-time message the wallet must sign to prove ownership.
	 */
	async createChallenge(req, res) {
		try {
			const { address, purpose = "login" } = req.body;
			const message = await authService.createChallenge(address, purpose, challengeBinding(req, req.body.uri));
			res.set("Cache-Control", "no-store");
			res.json({ success: true, data: { message } });
		} catch (error) {
			res.status(error.status || 400).json({ success: false, error: error.message });
		}
	}

	/**
	 * POST /api/auth/login { address, signature }
	 * Verifies the signed challenge and issues a JWT for profile routes.
	 * On successful login, rotates the session token: old tokens are invalidated,
	 * and the new token is bound to the client's IP subnet.
	 */
	async login(req, res) {
		return authController._login(req, res, false);
	}

	async _login(req, res, siws) {
		try {
			const { address, signature, referralCode } = req.body;
			if (!address) throw new Error("Wallet address is required");

			const binding = challengeBinding(req, req.body.uri);
			if (siws) {
				await authService.verifySIWSSignature(address, req.body.message, signature, {
					...binding, requireMessage: true, signatureEncoding: req.body.signatureEncoding ?? "hex",
				});
			} else {
				await authService.verifySignature(address, signature, "login", binding);
			}
			const user = await userModel.findOrCreateByAddress(address);
			if (user?.is_deleted) throw new Error("Account has been deleted");

			// Get client IP subnet for binding
			const ipSubnet = getIpSubnetFromRequest(req);

			// Issue an access token plus a rotating, HTTP-only refresh token family.
			const session = await authService.createSessionTokens(address, ipSubnet);
			const token = session.token;

			// Decode token to get JTI and TTL
			const decoded = jwt.decode(token);
			const jti = decoded?.jti;
			const expiresAt = decoded?.exp;
			const ttlSeconds = expiresAt
				? Math.ceil(expiresAt - Date.now() / 1000)
				: session.expiresIn;

			// Rotate session: blacklist old JTI and store new one with IP binding
			if (jti && ttlSeconds > 0) {
				await sessionService.rotateSession(address, jti, ipSubnet, ttlSeconds);
			}

			appendRefreshCookie(res, session.refreshToken);

			res.set("Cache-Control", "no-store");
			res.json({ success: true, expiresIn: session.expiresIn, data: { token, user } });
		} catch (error) {
			res.status(error.status || 401).json({ success: false, error: error.message });
		}
	}

	/** POST /api/auth/refresh rotates the refresh cookie and returns a new access token. */
	async refreshToken(req, res) {
		try {
			const rawToken = readRefreshToken(req);
			if (!rawToken) {
				appendRefreshCookie(res, "", 0);
				return res.status(401).json({ success: false, error: "Refresh token is required" });
			}
			const session = await authService.rotateRefreshToken(rawToken, {
				ipSubnet: getIpSubnetFromRequest(req),
			});
			appendRefreshCookie(res, session.refreshToken);
			res.set("Cache-Control", "no-store");
			res.json({
				success: true,
				token: session.token,
				expiresIn: session.expiresIn,
				data: { token: session.token, expiresIn: session.expiresIn },
			});
		} catch (error) {
			const status = error.status || 401;
			if (status === 401) appendRefreshCookie(res, "", 0);
			res.set("Cache-Control", "no-store");
			res.status(status).json({ success: false, error: error.message });
		}
	}

	/** POST /api/auth/logout-all revokes every active token family for the caller. */
	async logoutAll(req, res) {
		try {
			const address = req.user?.address;
			if (!address) {
				return res.status(401).json({ success: false, error: "Authentication required" });
			}
			const revokedFamilies = await authService.revokeAllUserFamilies(address);
			appendRefreshCookie(res, "", 0);
			res.set("Cache-Control", "no-store");
			res.json({
				success: true,
				message: "All sessions revoked",
				data: { revokedFamilies },
			});
		} catch (error) {
			res.status(error.status || 500).json({ success: false, error: error.message });
		}
	}

	/**
	 * GET /api/auth/profile (protected)
	 * The caller's profile plus match stats and recent matches (cached).
	 */
	async getProfile(req, res) {
		try {
			const profile = await userModel.getUserProfile(req.user.address);
			if (!profile) return res.status(404).json({ success: false, error: "Profile not found" });
			res.json({ success: true, data: await withPercentile(profile, req.user.address) });
		} catch (error) {
			res.status(500).json({ success: false, error: error.message });
		}
	}

	/**
	 * GET /api/users/:address/profile (public)
	 * Any player's profile, stats and recent matches, for profile pages and
	 * leaderboards. Served from the Redis profile cache when available.
	 */
	async getPublicProfile(req, res) {
		try {
			const profile = await userModel.getUserProfile(req.params.address);
			if (!profile) return res.status(404).json({ success: false, error: "Profile not found" });
			res.json({ success: true, data: await withPercentile(profile, req.params.address) });
		} catch (error) {
			res.status(500).json({ success: false, error: error.message });
		}
	}

	/**
	 * PUT /api/auth/profile (protected) { username?, avatar_url?, bio?, country? }
	 */
	async updateProfile(req, res) {
		try {
			const parsed = updateProfileSchema.safeParse(req.body || {});
			if (!parsed.success) {
				return res.status(400).json({
					success: false,
					error: "Invalid profile fields",
					fields: parsed.error.flatten().fieldErrors,
				});
			}
			const user = await userModel.updateProfile(req.user.address, parsed.data);
			res.json({ success: true, data: user });
		} catch (error) {
			const duplicate = error.code === "23505" || /duplicate|unique.*username/i.test(error.message);
			res.status(duplicate ? 409 : (error.status || 400)).json({ success: false, error: error.message });
		}
	}

	/**
	 * POST /api/users/delete-account (protected) { signature }
	 * Requires a fresh deletion-purpose wallet signature before redacting PII.
	 */
	async deleteAccount(req, res) {
		try {
			const { signature } = req.body || {};
			const address = req.user.address;
			await authService.verifySignature(address, signature, "delete-account", challengeBinding(req, req.body.uri));

			const result = await userModel.anonymizeUser(address);
			await sessionService.revokeAll(address);

			res.json({
				success: true,
				message: "Account data has been redacted",
				data: result,
			});
		} catch (error) {
			const status = /signature|challenge/i.test(error.message) ? 401 : 500;
			res.status(status).json({ success: false, error: error.message });
		}
	}
}

const authController = new AuthController();
module.exports = authController;
module.exports.updateProfileSchema = updateProfileSchema;
module.exports.sanitizeBio = sanitizeBio;
