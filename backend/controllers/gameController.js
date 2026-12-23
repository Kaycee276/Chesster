const gameModel = require("../models/gameModel");
const userModel = require("../models/userModel");
const timerService = require("../services/timerService");
const eventBus = require("../services/eventBus");
const replayService = require("../services/replayService");
const chessEngine = require("../services/chessEngine");
const zlib = require("zlib");

// Comment line sent periodically so proxies don't drop an idle replay stream.
const REPLAY_HEARTBEAT_MS = 15000;
const auditService = require("../services/auditService");
const leaderboardService = require("../services/leaderboardService");
const analyticsService = require("../services/analyticsService");
const pgnService = require("../services/pgnService");
const { getRedisClient } = require("../config/redis");

const AUDIT_FORMATS = new Set(["json", "csv"]);

// How long a game-state snapshot (game + moves) used for reconnect/state
// reconciliation (Issue #434) may be served from cache before refetching.
// Kept intentionally short: it only exists to collapse duplicate Supabase
// round trips when a flaky connection emits several reconcile/reconnect
// attempts within the same instant, not to serve long-lived stale data. The
// live clock is always computed fresh by timerService and is never cached.
const GAME_STATE_SNAPSHOT_TTL_MS = 500;

// Draw-by-agreement lifecycle guards (Issue #955).
const MIN_PLY_FOR_DRAW_OFFER = 4;
const DRAW_OFFER_COOLDOWN_PLIES = 6;
const DRAW_OFFER_TTL_MS = gameModel.DRAW_OFFER_TTL_MS || 30 * 1000;
const VALID_PLAYER_COLORS = new Set(["white", "black"]);

class GameController {
	constructor() {
		for (const key of Object.getOwnPropertyNames(Object.getPrototypeOf(this))) {
			if (typeof this[key] === "function" && key !== "constructor") {
				this[key] = this[key].bind(this);
			}
		}
		// gameCode -> { snapshot: { game, moves }, expiresAt }
		this._gameStateSnapshotCache = new Map();
		// gameCode -> Timeout handle for 30s auto-expiration of pending draw offers
		this._drawOfferTimers = new Map();
	}

	/** Cancel any pending auto-expiration timer for a game's draw offer. */
	clearDrawOfferTimer(gameCode) {
		const existingTimer = this._drawOfferTimers.get(gameCode);
		if (existingTimer) {
			clearTimeout(existingTimer);
			this._drawOfferTimers.delete(gameCode);
		}
	}

	/** Cancel all pending draw-offer expiration timers (used for clean shutdown / tests). */
	clearAllDrawOfferTimers() {
		for (const timer of this._drawOfferTimers.values()) {
			clearTimeout(timer);
		}
		this._drawOfferTimers.clear();
	}

	/**
	 * Validate whether `playerColor` may currently submit a draw offer in `game` (Issue #955).
	 * Enforces: valid color, active game, minimum ply >= 4 (after move 2),
	 * 6-ply per-player cooldown, and no duplicate/conflicting active offer.
	 *
	 * @param {object|null} game
	 * @param {string} playerColor
	 * @param {number|null} lastOfferPly
	 * @param {{ offerExpired?: boolean }} [options]
	 * @returns {{ ok: true, playerColor: "white"|"black", currentPly: number } | { ok: false, status: number, error: string, remainingPlies?: number }}
	 */
	validateDrawOffer(game, playerColor, lastOfferPly = null, { offerExpired = false } = {}) {
		const normalizedColor = typeof playerColor === "string" ? playerColor.trim().toLowerCase() : "";
		if (!VALID_PLAYER_COLORS.has(normalizedColor)) {
			return { ok: false, status: 400, error: "Invalid player color" };
		}
		if (!game) {
			return { ok: false, status: 404, error: "Game not found" };
		}
		if (game.status !== "active") {
			return { ok: false, status: 400, error: "Game is not active" };
		}

		const parsedPly = Number(game.move_count ?? 0);
		const currentPly = Number.isFinite(parsedPly) ? Math.max(0, Math.floor(parsedPly)) : 0;

		if (currentPly < MIN_PLY_FOR_DRAW_OFFER) {
			return {
				ok: false,
				status: 400,
				error: "Draw offers are allowed after move 2",
			};
		}

		if (
			lastOfferPly !== null &&
			lastOfferPly !== undefined &&
			Number.isFinite(Number(lastOfferPly)) &&
			currentPly - Number(lastOfferPly) < DRAW_OFFER_COOLDOWN_PLIES
		) {
			const elapsed = Math.max(0, currentPly - Number(lastOfferPly));
			return {
				ok: false,
				status: 429,
				error: "Please wait before offering another draw",
				remainingPlies: DRAW_OFFER_COOLDOWN_PLIES - elapsed,
			};
		}

		if (game.draw_offer && !offerExpired) {
			if (game.draw_offer === normalizedColor) {
				return {
					ok: false,
					status: 429,
					error: "Please wait before offering another draw",
				};
			}
			return {
				ok: false,
				status: 409,
				error: "A draw offer from your opponent is already pending",
			};
		}

		return { ok: true, playerColor: normalizedColor, currentPly };
	}

	/**
	 * Schedule automatic expiration of an unanswered draw offer after 30 seconds.
	 * Uses `.unref()` so timers never prevent clean process or test shutdown.
	 */
	_scheduleDrawOfferExpiration(gameCode, offeredBy, io) {
		this.clearDrawOfferTimer(gameCode);
		const timer = setTimeout(async () => {
			this._drawOfferTimers.delete(gameCode);
			try {
				const currentGame = await gameModel.getGame(gameCode);
				if (!currentGame || currentGame.status !== "active" || currentGame.draw_offer !== offeredBy) {
					return;
				}
				const clearedGame = typeof gameModel.clearDrawOffer === "function"
					? await gameModel.clearDrawOffer(gameCode)
					: { ...currentGame, draw_offer: null };
				this.invalidateGameStateSnapshot(gameCode);
				if (io && typeof io.to === "function") {
					io.to(gameCode).emit("game:draw_declined", {
						gameCode,
						offeredBy,
						declinedBy: null,
						reason: "expired",
						ply: Number(currentGame.move_count ?? 0),
					});
					io.to(gameCode).emit("game-update", clearedGame);
				}
			} catch (error) {
				console.warn(`[GameController] Failed to expire draw offer for ${gameCode}:`, error.message);
			}
		}, DRAW_OFFER_TTL_MS);

		if (typeof timer.unref === "function") {
			timer.unref();
		}
		this._drawOfferTimers.set(gameCode, timer);
	}

	/**
	 * Builds (or returns a short-lived cached) snapshot of a game's
	 * authoritative state used for reconnect/state-reconciliation (Issue #434):
	 * the current game row and its full move list. See `invalidateGameStateSnapshot`.
	 *
	 * @param {string} gameCode
	 * @returns {Promise<{game: object, moves: object[]}|null>}
	 */
	async getGameStateSnapshot(gameCode) {
		const cached = this._gameStateSnapshotCache.get(gameCode);
		if (cached && cached.expiresAt > Date.now()) {
			return cached.snapshot;
		}

		const game = await gameModel.getGame(gameCode);
		if (!game) return null;

		const moves = await gameModel.getMoves(gameCode);
		const snapshot = { game, moves };

		this._gameStateSnapshotCache.set(gameCode, {
			snapshot,
			expiresAt: Date.now() + GAME_STATE_SNAPSHOT_TTL_MS,
		});
		return snapshot;
	}

	/** Drops any cached snapshot so the next reconcile/reconnect reads fresh state. */
	invalidateGameStateSnapshot(gameCode) {
		this._gameStateSnapshotCache.delete(gameCode);
	}

	publishGameEnded(game, endReason) {
		if (!game || game.status !== "finished") return;
		const winnerAddress = game.winner === "white"
			? game.player_white_address
			: game.winner === "black" ? game.player_black_address : null;
		eventBus.publish("game.ended", {
			gameId: game.id,
			gameCode: game.game_code,
			winner: game.winner,
			winnerAddress,
			playerWhiteAddress: game.player_white_address,
			playerBlackAddress: game.player_black_address,
			endReason: endReason || game.end_reason || "conclusion",
		}).catch(() => {});
		leaderboardService.syncPlayerStats(game).catch(() => {});
	}

	/** Build the public lobby payload emitted over HTTP and Socket.IO. */
	_buildOpenChallenge(game, profile = null) {
		const wagerAmount = Number(game?.wager_amount) || 0;
		const creatorElo = Number(profile?.elo_rating);
		return {
			gameCode: game.game_code,
			creatorAddress: game.player_white_address || null,
			creatorUsername: profile?.username || null,
			creatorElo: Number.isFinite(creatorElo) && creatorElo > 0 ? creatorElo : 1200,
			timeControlSeconds: Number(game.time_control_seconds) || 600,
			timeIncrementSeconds: Number(game.time_increment_seconds) || 0,
			variant: game.variant || game.game_type || "standard",
			wagerAmount,
			tokenAddress: game.token_address || null,
			tokenSymbol:
				typeof analyticsService.resolveAssetSymbol === "function"
					? analyticsService.resolveAssetSymbol(game.token_address)
					: game.token_address ? "TOKEN" : "XLM",
			createdAt: game.created_at || new Date().toISOString(),
		};
	}

	_emitLobbyEvent(io, event, payload) {
		if (!io || typeof io.to !== "function") return;
		io.to("lobby:feed").emit(event, payload);
	}

	async _profileMapForGames(games) {
		const addresses = [...new Set((games || []).map((game) => game?.player_white_address).filter(Boolean))];
		if (addresses.length === 0 || typeof userModel.getLobbyProfiles !== "function") {
			return new Map();
		}
		try {
			const profiles = await userModel.getLobbyProfiles(addresses);
			return profiles instanceof Map ? profiles : new Map(Object.entries(profiles || {}));
		} catch (error) {
			console.warn("[Lobby] Could not load creator profiles:", error.message);
			return new Map();
		}
	}

	_emitChallengeCreated(io, game) {
		const challenge = this._buildOpenChallenge(game);
		this._emitLobbyEvent(io, "lobby:challenge_created", challenge);

		// A live Socket.IO server can enrich the event with the creator's
		// display name and rating without delaying the REST response.
		if (io?.sockets && (game?.player_white_address || game?.token_address)) {
			this._profileMapForGames([game])
				.then((profiles) => {
					const profile = profiles.get(game.player_white_address);
					if (profile && (profile.username || profile.elo_rating)) {
						this._emitLobbyEvent(
							io,
							"lobby:challenge_created",
							this._buildOpenChallenge(game, profile),
						);
					}
				})
				.catch(() => {});
		}
	}

	async createGame(req, res) {
		try {
			const {
				gameType,
				wagerAmount,
				playerWhiteAddress,
				timeControlSeconds,
				gameCode,
				timeControlPreset,
				timeIncrementSeconds,
			} = req.body;

			const game = await gameModel.createGame(
				gameType,
				wagerAmount,
				playerWhiteAddress,
				timeControlSeconds || 600,
				gameCode || null,
				timeControlPreset || null,
				timeIncrementSeconds || 0,
			);
			if (game?.status === "waiting") {
				this._emitChallengeCreated(req.app.get("io"), game);
			}
			res.status(201).json({ success: true, data: game });
		} catch (error) {
			res.status(500).json({ success: false, error: error.message });
		}
	}

	/** GET /api/time-controls — expose the supported presets to clients. */
	async getTimeControls(req, res) {
		res.json({ success: true, data: timerService.getTimeControls() });
	}

	async joinGame(req, res) {
		try {
			const { gameCode } = req.params;
			const { playerColor, playerAddress, referralCode } = req.body;
			if (playerAddress && referralCode) {
				const userModel = require("../models/userModel");
				await userModel.findOrCreateByAddress(playerAddress, referralCode);
			}
			const game = await gameModel.joinGame(
				gameCode,
				playerColor,
				playerAddress,
			);

			let clock = null;
			if (game.status === "active") {
				clock = timerService.startClock(gameCode, {
					preset: game.time_control_preset,
					baseSeconds: game.time_control_seconds || 600,
					incrementSeconds: game.time_increment_seconds || 0,
					turn: game.current_turn || "white",
				});
			}

			const io = req.app.get("io");
			io.to(gameCode).emit("game-update", { ...game, clock });
			if (game.status === "active") {
				this._emitLobbyEvent(io, "lobby:challenge_removed", {
					gameCode,
					reason: "matched",
				});
				this._emitLobbyEvent(io, "lobby:challenge_matched", {
					gameCode,
					matchedBy: playerAddress || null,
				});
			}

			res.json({ success: true, data: { ...game, clock } });
		} catch (error) {
			res.status(error.statusCode || 400).json({ success: false, error: error.message });
		}
	}

	async getGame(req, res) {
		try {
			const { gameCode } = req.params;
			const game = await gameModel.getGame(gameCode);
			const clock = timerService.getClockState(gameCode);
			res.json({ success: true, data: { ...game, clock } });
		} catch (error) {
			res.status(404).json({ success: false, error: error.message });
		}
	}

	async getPendingGames(req, res) {
		try {
			const games = await gameModel.getPendingGames();
			const profiles = await this._profileMapForGames(games);
			res.json({
				success: true,
				data: games.map((game) =>
					this._buildOpenChallenge(game, profiles.get(game.player_white_address))
				),
			});
		} catch (error) {
			res.status(500).json({ success: false, error: error.message });
		}
	}

	async cancelPendingGame(req, res) {
		try {
			const { gameCode } = req.params;
			const { playerAddress } = req.body || {};
			const game = await gameModel.cancelPendingGame(gameCode, playerAddress);
			this._emitLobbyEvent(req.app.get("io"), "lobby:challenge_removed", {
				gameCode,
				reason: "cancelled",
			});
			res.json({ success: true, data: game });
		} catch (error) {
			const status = error.statusCode || (error.message === "Game not found" ? 404 : 400);
			res.status(status).json({ success: false, error: error.message });
		}
	}

	async makeMove(req, res) {
		try {
			const { gameCode } = req.params;
			const { from, to, promotion } = req.body;

			const previousGame = await gameModel.getGame(gameCode);
			if (!previousGame) {
				return res.status(404).json({ success: false, error: "Game not found" });
			}
			const moverColor = previousGame.current_turn;
			const pendingDrawOffer = previousGame.draw_offer || null;
			const game = await gameModel.makeMove(gameCode, from, to, promotion);
			this.invalidateGameStateSnapshot(gameCode);

			const io = req.app?.get?.("io");
			if (pendingDrawOffer && pendingDrawOffer !== moverColor) {
				this.clearDrawOfferTimer(gameCode);
				if (typeof gameModel.clearActiveDrawOffer === "function") {
					await gameModel.clearActiveDrawOffer(gameCode);
				}
				if (io && typeof io.to === "function") {
					io.to(gameCode).emit("game:draw_declined", {
						gameCode,
						offeredBy: pendingDrawOffer,
						declinedBy: moverColor,
						reason: "implicit_move",
						ply: Number(game?.move_count ?? (Number(previousGame.move_count ?? 0) + 1)),
					});
				}
			}

			let clock = null;
			if (game.status === "active") {
				clock = timerService.applyMove(gameCode, moverColor);
			} else {
				this.clearDrawOfferTimer(gameCode);
				if (typeof gameModel.clearDrawOfferState === "function") {
					await gameModel.clearDrawOfferState(gameCode);
				}
				timerService.clearTimer(gameCode);
				timerService.clearClock(gameCode);
				this.publishGameEnded(game);
				await userModel.invalidateProfilesForGame(game);

				// If tournament match concluded, advance round
				if (game.status === "finished") {
					try {
						const tournamentModel = require("../models/tournamentModel");
						const tournamentService = require("../services/tournamentService");
						const match = await tournamentModel.getMatchByGameCode(gameCode);
						const winningAddress = game.winner === "white" ? game.player_white_address : game.player_black_address;
						if (match && winningAddress) {
							tournamentService.advanceRound(match.tournament_id, match.id, winningAddress).catch(() => {});
						}
					} catch { /* non-critical */ }
				}
			}

			if (io && typeof io.to === "function") {
				io.to(gameCode).emit("game-update", { ...game, clock });
			}

			res.json({ success: true, data: { ...game, clock } });
		} catch (error) {
			res.status(400).json({ success: false, error: error.message });
		}
	}

	async getMoves(req, res) {
		try {
			const { gameCode } = req.params;
			if (!/^[A-Za-z0-9_-]{3,64}$/.test(gameCode)) {
				return res.status(400).json({ success: false, error: "Invalid game code" });
			}
			const rawFromPly = req.query.fromPly === undefined ? 1 : Number(req.query.fromPly);
			const rawLimit = req.query.limit === undefined ? 100 : Number(req.query.limit);
			if (!Number.isInteger(rawFromPly) || rawFromPly < 1 || !Number.isInteger(rawLimit)) {
				return res.status(400).json({ success: false, error: "fromPly and limit must be integers" });
			}
			const fromPly = rawFromPly;
			const limit = Math.min(200, Math.max(1, rawLimit));
			const game = await gameModel.getGame(gameCode);
			if (!game) return res.status(404).json({ success: false, error: "Game not found" });
			const ordered = [...await gameModel.getMoves(gameCode)].sort((a, b) => a.move_number - b.move_number);
			const frames = replayService.buildReplayFrames(game, ordered);
			let board = chessEngine.initBoard();
			const normalized = ordered.map((move, index) => {
				const after = Array.isArray(move.board_state_after) ? move.board_state_after : board;
				const san = replayService.moveToSan(board, move, after);
				board = after;
				const frame = frames[index];
				return {
					ply: move.move_number,
					player: move.player,
					san,
					uci: frame.uci,
					from: frame.uci?.slice(0, 2) || null,
					to: frame.uci?.slice(2, 4) || null,
					fenAfter: frame.fen,
					isCheck: Boolean(move.is_check),
					isCheckmate: Boolean(move.is_checkmate),
					createdAt: move.created_at,
				};
			});
			const moves = normalized.filter((move) => move.ply >= fromPly).slice(0, limit);
			res.setHeader("Cache-Control", game.status === "finished" || game.status === "completed"
				? "public, max-age=300"
				: "no-store");
			return res.json({ success: true, data: { gameCode, totalMoves: normalized.length, moves } });
		} catch (error) {
			res.status(404).json({ success: false, error: error.message });
		}
	}

	async exportPgn(req, res) {
		try {
			const { gameCode } = req.params;
			const game = await gameModel.getGame(gameCode);
			if (!game) return res.status(404).json({ success: false, error: "Game not found" });
			const moves = await gameModel.getMoves(gameCode);
			// Annotated export with per-move [%clk] / [%eval] comments (Issue #463).
			const ratings = await replayService.fetchPlayerRatings(game);
			const pgn = pgnService.generateGamePGN(game, moves, { ratings });
			const headers = pgnService.getPgnDownloadHeaders ? pgnService.getPgnDownloadHeaders(game) : {
				"Content-Type": "application/x-chess-pgn; charset=utf-8",
				"Content-Disposition": `attachment; filename="${pgnService.generatePgnFilename ? pgnService.generatePgnFilename(game) : `game-${game.game_code || game.id}.pgn`}"`,
			};
			res.set(headers);

			const acceptEncoding = req.headers['accept-encoding'] || '';
			if (acceptEncoding.includes('gzip')) {
				res.setHeader('Content-Encoding', 'gzip');
				zlib.gzip(pgn, (err, buffer) => {
					if (err) return res.status(500).json({ success: false, error: err.message });
					res.send(buffer);
				});
			} else {
				return res.send(pgn);
			}
		} catch (error) {
			return res.status(500).json({ success: false, error: error.message });
		}
	}

	/**
	 * POST /api/games/import-pgn — bulk import of historical matches or
	 * tournament archives (Issue #436). Streams the uploaded PGN text through
	 * `pgnService` so multi-game, multi-megabyte archives are parsed and
	 * validated incrementally rather than blocking the event loop, and
	 * batch-inserts valid games 50 at a time. Malformed games are skipped and
	 * reported individually instead of failing the whole import.
	 */
	async importPgnHandler(req, res) {
		try {
			const pgnText = typeof req.body === "string" ? req.body : req.body?.pgn;
			if (!pgnText || !pgnText.trim()) {
				return res.status(400).json({ success: false, error: "Request body must contain PGN text" });
			}

			const summary = await pgnService.importPgn(pgnText, {
				persistBatch: (batch) => gameModel.batchImportGames(batch),
			});

			return res.json({ success: true, data: summary });
		} catch (error) {
			return res.status(500).json({ success: false, error: error.message });
		}
	}

	async resignGame(req, res) {
		try {
			const { gameCode } = req.params;
			const { playerColor } = req.body;
			const game = await gameModel.resignGame(gameCode, playerColor);
			this.clearDrawOfferTimer(gameCode);
			this.invalidateGameStateSnapshot(gameCode);
			this.publishGameEnded(game, "resignation");

			timerService.clearTimer(gameCode);
			timerService.clearClock(gameCode);
			await userModel.invalidateProfilesForGame(game);

			// If tournament match concluded, advance round
			try {
				const tournamentModel = require("../models/tournamentModel");
				const tournamentService = require("../services/tournamentService");
				const match = await tournamentModel.getMatchByGameCode(gameCode);
				const winningAddress = playerColor === "white" ? game.player_black_address : game.player_white_address;
				if (match && winningAddress) {
					tournamentService.advanceRound(match.tournament_id, match.id, winningAddress).catch(() => {});
				}
			} catch { /* non-critical */ }

			const io = req.app.get("io");
			io.to(gameCode).emit("game-update", game);

			res.json({ success: true, data: game });
		} catch (error) {
			res.status(400).json({ success: false, error: error.message });
		}
	}

	/**
	 * Handle abandonment forfeit when a disconnected player fails to reconnect
	 * within the grace period (Issue #677).
	 *
	 * @param {string} gameCode - The game code
	 * @param {string} forfeitedPlayerAddress - Address of the player who abandoned
	 * @param {object} [io] - Optional socket.io instance for broadcasting
	 * @returns {Promise<object>} Updated game object
	 */
	async handleForfeitByAbandonment(gameCode, forfeitedPlayerAddress, io = null) {
		try {
			const game = await gameModel.getGame(gameCode);
			if (!game) throw new Error("Game not found");
			if (game.status !== "active") throw new Error("Game is not active");

			const forfeitedPlayerColor = game.player_white_address === forfeitedPlayerAddress ? "white" : "black";
			const winningPlayerColor = forfeitedPlayerColor === "white" ? "black" : "white";

			// Use resignGame logic to end the match
			const updatedGame = await gameModel.resignGame(gameCode, forfeitedPlayerColor);
			this.clearDrawOfferTimer(gameCode);
			this.invalidateGameStateSnapshot(gameCode);
			this.publishGameEnded(updatedGame, "abandonment");

			timerService.clearTimer(gameCode);
			timerService.clearClock(gameCode);
			await userModel.invalidateProfilesForGame(updatedGame);

			// If tournament match concluded, advance round
			try {
				const tournamentModel = require("../models/tournamentModel");
				const tournamentService = require("../services/tournamentService");
				const match = await tournamentModel.getMatchByGameCode(gameCode);
				const winnerAddress = updatedGame.winner === "white"
					? updatedGame.player_white_address
					: updatedGame.player_black_address;
				if (match && winnerAddress) {
					tournamentService.advanceRound(match.tournament_id, match.id, winnerAddress).catch(() => {});
				}
			} catch { /* non-critical */ }

			if (io) {
				io.to(gameCode).emit("game-update", updatedGame);
			}

			return updatedGame;
		} catch (error) {
			console.error(`[GameController] handleForfeitByAbandonment failed for ${gameCode}:`, error.message);
			throw error;
		}
	}

	async offerDraw(req, res) {
		try {
			const { gameCode } = req.params;
			const { playerColor } = req.body || {};
			const normalizedColor = typeof playerColor === "string" ? playerColor.trim().toLowerCase() : "";
			if (!VALID_PLAYER_COLORS.has(normalizedColor)) {
				return res.status(400).json({ success: false, error: "Invalid player color" });
			}

			const existingGame = await gameModel.getGame(gameCode);
			const lastOfferPly = typeof gameModel.getLastDrawOfferPly === "function"
				? await gameModel.getLastDrawOfferPly(gameCode, normalizedColor)
				: null;
			const offerExpired =
				existingGame?.draw_offer && typeof gameModel.isDrawOfferExpired === "function"
					? await gameModel.isDrawOfferExpired(gameCode)
					: false;

			const validation = this.validateDrawOffer(existingGame, normalizedColor, lastOfferPly, {
				offerExpired,
			});
			if (!validation.ok) {
				const body = { success: false, error: validation.error };
				if (validation.remainingPlies !== undefined) {
					body.remainingPlies = validation.remainingPlies;
				}
				return res.status(validation.status).json(body);
			}

			const game = await gameModel.offerDraw(gameCode, validation.playerColor, {
				currentPly: validation.currentPly,
			});
			this.invalidateGameStateSnapshot(gameCode);

			const io = req.app?.get?.("io");
			this._scheduleDrawOfferExpiration(gameCode, validation.playerColor, io);
			if (io && typeof io.to === "function") {
				io.to(gameCode).emit("game-update", game);
			}

			return res.json({ success: true, data: game });
		} catch (error) {
			return res.status(error.statusCode || 400).json({ success: false, error: error.message });
		}
	}

	async acceptDraw(req, res) {
		try {
			const { gameCode } = req.params;
			const playerColor = req.body?.playerColor;
			const game = playerColor !== undefined
				? await gameModel.acceptDraw(gameCode, playerColor)
				: await gameModel.acceptDraw(gameCode);
			this.clearDrawOfferTimer(gameCode);
			this.invalidateGameStateSnapshot(gameCode);
			this.publishGameEnded(game, "draw_agreed");

			timerService.clearTimer(gameCode);
			timerService.clearClock(gameCode);
			await userModel.invalidateProfilesForGame(game);

			const io = req.app?.get?.("io");
			if (io && typeof io.to === "function") {
				io.to(gameCode).emit("game-update", game);
			}

			return res.json({ success: true, data: game });
		} catch (error) {
			return res.status(error.statusCode || 400).json({ success: false, error: error.message });
		}
	}

	async claimDraw(req, res) {
		try {
			const { gameCode } = req.params;
			const game = await gameModel.claimDraw(gameCode);
			this.clearDrawOfferTimer(gameCode);
			this.invalidateGameStateSnapshot(gameCode);

			timerService.clearTimer(gameCode);
			timerService.clearClock(gameCode);
			await userModel.invalidateProfilesForGame(game);

			const io = req.app?.get?.("io");
			if (io && typeof io.to === "function") {
				io.to(gameCode).emit("game-update", game);
			}

			return res.json({ success: true, data: game });
		} catch (error) {
			return res.status(error.statusCode || 400).json({ success: false, error: error.message });
		}
	}

	/**
	 * GET /api/games/:id/stream?speed=1|2|5 (Issue #245)
	 * Replays a game's moves over Server-Sent Events, pacing each `move`
	 * event by the move's original duration divided by the speed multiplier.
	 * Events: `start` (game metadata), `move` (one per move, `id` = move
	 * index, so clients can resume with Last-Event-ID) and `end` (result).
	 */
	async streamGameReplay(req, res) {
		const { id } = req.params;
		const speed = replayService.parseSpeed(req.query.speed);
		if (speed === null) {
			return res.status(400).json({
				success: false,
				error: `speed must be a number between ${replayService.MIN_SPEED} and ${replayService.MAX_SPEED}`,
			});
		}

		let game;
		let frames;
		try {
			game = await gameModel.getGame(id);
			if (!game) throw new Error("Game not found");
			frames = replayService.buildReplayFrames(game, await gameModel.getMoves(id));
		} catch (error) {
			return res.status(404).json({ success: false, error: error.message });
		}

		// Resume after the last move the client saw (reconnect or ?from=N).
		const resumeFrom = parseInt(req.headers["last-event-id"] ?? req.query.startPly ?? req.query.from ?? "0", 10);
		let next = Number.isInteger(resumeFrom) ? Math.min(Math.max(resumeFrom, 0), frames.length) : 0;

		res.writeHead(200, {
			"Content-Type": "text/event-stream; charset=utf-8",
			"Cache-Control": "no-cache, no-transform",
			Connection: "keep-alive",
			"X-Accel-Buffering": "no",
		});

		let closed = false;
		let timer = null;
		const heartbeat = setInterval(() => res.write(": keep-alive\n\n"), REPLAY_HEARTBEAT_MS);

		const cleanup = () => {
			closed = true;
			clearTimeout(timer);
			clearInterval(heartbeat);
		};
		// "close" fires when the client disconnects (and after res.end()).
		res.on("close", cleanup);

		const send = (event, onFlushed) => {
			if (res.write(replayService.formatSSE(event))) onFlushed();
			else res.once("drain", onFlushed);
		};

		const scheduleNext = () => {
			if (closed) return;
			if (next >= frames.length) {
				send({
					event: "end",
					data: { gameCode: game.game_code, status: game.status, winner: game.winner || null, endReason: game.end_reason || null },
				}, () => {});
				cleanup();
				res.end();
				return;
			}

			const frame = frames[next];
			timer = setTimeout(() => {
				if (closed) return;
				next += 1;
				send({ event: "move", id: frame.index, data: frame }, scheduleNext);
			}, replayService.replayDelayMs(frame.durationMs, speed));
		};

		res.write(`retry: 3000\n\n`);
		send({
			event: "start",
			data: {
				gameCode: game.game_code,
				speed,
				totalMoves: frames.length,
				resumeFrom: next,
				players: { white: game.player_white_address || null, black: game.player_black_address || null },
				timeControlSeconds: game.time_control_seconds ?? null,
				incrementSeconds: game.time_increment_seconds ?? null,
				startedAt: game.game_started_at || null,
			},
		}, scheduleNext);
	}

	/**
	 * GET /api/games/:id/audit-export?format=json|csv&download=true (Issue #243)
	 * Forensic audit package for dispute resolution. `:id` is the game UUID or
	 * game code. Restricted to the match's two players and platform admins.
	 */
	async exportMatchAudit(req, res) {
		try {
			const { id } = req.params;
			const format = String(req.query.format || "json").toLowerCase();
			if (!AUDIT_FORMATS.has(format)) {
				return res.status(400).json({ success: false, error: "format must be one of: json, csv" });
			}

			const game = await auditService.getGame(id);
			if (!game) {
				return res.status(404).json({ success: false, error: "Game not found" });
			}
			if (!auditService.canAccessAudit(req.user, game)) {
				return res.status(403).json({ success: false, error: "Only match players and admins can export this audit log" });
			}

			const audit = await auditService.buildAuditPackage(game);
			const filename = `chesster-audit-${game.game_code || game.id}`;

			res.set({
				"Cache-Control": "no-store",
				"X-Audit-Outcome-Hash": audit.integrity.outcomeHash,
				"X-Audit-Signature": audit.integrity.signature,
				"Access-Control-Expose-Headers": "Content-Disposition, X-Audit-Outcome-Hash, X-Audit-Signature",
			});

			if (format === "csv") {
				res.setHeader("Content-Disposition", `attachment; filename="${filename}.csv"`);
				res.type("text/csv; charset=utf-8");
				return res.send(auditService.toCsv(audit));
			}

			if (["1", "true"].includes(String(req.query.download).toLowerCase())) {
				res.setHeader("Content-Disposition", `attachment; filename="${filename}.json"`);
			}
			res.json({ success: true, data: audit });
		} catch (error) {
			res.status(500).json({ success: false, error: error.message });
		}
	}

	/**
	 * GET /api/games/:id/verify-audit (Issue #667)
	 * Verify SHA-256 match audit integrity by recomputing the move chain hash.
	 * Public endpoint for independent verification without authentication.
	 */
	async verifyMatchAudit(req, res) {
		try {
			const { id } = req.params;
			const result = await auditService.verifyMatchAuditIntegrity(id);
			res.json({ success: true, data: result });
		} catch (error) {
			const isNotFound = error.message?.includes("not found");
			res.status(isNotFound ? 404 : 500).json({ success: false, error: error.message });
		}
	}

	async getChatMessages(req, res) {
		try {
			const { gameCode } = req.params;
			const messages = await gameModel.getChatMessages(gameCode);
			res.json({ success: true, data: messages });
		} catch (error) {
			res.status(404).json({ success: false, error: error.message });
		}
	}

	async getGameHistory(req, res) {
		try {
			const {
				playerAddress,
				status,
				dateFrom,
				dateTo,
				page,
				pageSize,
				sortBy,
				sortOrder,
				cursor,
			} = req.query;

			const filters = {
				playerAddress: playerAddress || null,
				status: status || null,
				dateFrom: dateFrom || null,
				dateTo: dateTo || null,
				page: page !== undefined ? page : 1,
				pageSize: pageSize !== undefined ? pageSize : 20,
				sortBy: sortBy !== undefined ? sortBy : "created_at",
				sortOrder: sortOrder !== undefined ? sortOrder : "desc",
				cursor: cursor || null,
			};

			const result = await gameModel.getGameHistory(filters);
			res.json({ success: true, ...result });
		} catch (error) {
			const isClientError =
				error.message?.startsWith("Invalid") ||
				error.message?.includes("exceeds");
			res.status(isClientError ? 400 : 500).json({ success: false, error: error.message });
		}
	}

	async requestUndoMove(req, res) {
		try {
			const { gameCode } = req.params;
			const { playerColor } = req.body;

			const game = await gameModel.requestUndoMove(gameCode, playerColor);

			const io = req.app.get("io");
			io.to(gameCode).emit("game-update", game);

			res.json({ success: true, data: game });
		} catch (error) {
			res.status(400).json({ success: false, error: error.message });
		}
	}

	async acceptUndoMove(req, res) {
		try {
			const { gameCode } = req.params;
			const { playerColor } = req.body;

			const game = await gameModel.acceptUndoMove(gameCode, playerColor);

			const io = req.app.get("io");
			io.to(gameCode).emit("game-update", game);

			res.json({ success: true, data: game });
		} catch (error) {
			res.status(400).json({ success: false, error: error.message });
		}
	}

	async rejectUndoMove(req, res) {
		try {
			const { gameCode } = req.params;

			const game = await gameModel.rejectUndoMove(gameCode);

			const io = req.app.get("io");
			io.to(gameCode).emit("game-update", game);

			res.json({ success: true, data: game });
		} catch (error) {
			res.status(400).json({ success: false, error: error.message });
		}
	}

	/**
	 * Concludes a game, settles timers, and hooks into tournament advancement if linked to a match.
	 */
	async endGame(req, res) {
		try {
			const { gameCode } = req.params;
			const { winner, winnerAddress, endReason } = req.body;

			const tournamentModel = require("../models/tournamentModel");
			const tournamentService = require("../services/tournamentService");

			const game = await gameModel.getGame(gameCode);
			if (!game) {
				return res.status(404).json({ success: false, error: "Game not found" });
			}

			let winningAddress = winnerAddress;
			if (!winningAddress) {
				if (winner === "white") winningAddress = game.player_white_address;
				else if (winner === "black") winningAddress = game.player_black_address;
			}

			let tournamentAdvancement = null;
			const match = await tournamentModel.getMatchByGameCode(gameCode);
			if (match && winningAddress) {
				const { executeWithRetry } = require("../database/transactionRetry");
				tournamentAdvancement = await executeWithRetry(
					async () => tournamentService.advanceRound(
						match.tournament_id,
						match.id,
						winningAddress,
					),
					{ context: `endGame-advanceRound-${gameCode}` }
				);
			}

			this.clearDrawOfferTimer(gameCode);
			this.invalidateGameStateSnapshot(gameCode);
			if (typeof gameModel.clearDrawOfferState === "function") {
				await gameModel.clearDrawOfferState(gameCode);
			}
			timerService.clearTimer(gameCode);
			timerService.clearClock(gameCode);
			await userModel.invalidateProfileCache(game.player_white_address, game.player_black_address);

			const io = req.app.get("io");
			if (io) {
				io.to(gameCode).emit("game-ended", {
					gameCode,
					winner,
					winnerAddress: winningAddress,
					endReason: endReason || "conclusion",
				});
			}

			eventBus.publish("game.ended", {
				gameId: game.id,
				gameCode,
				winner,
				winnerAddress: winningAddress,
				playerWhiteAddress: game.player_white_address,
				playerBlackAddress: game.player_black_address,
				endReason: endReason || "conclusion",
			}).catch(() => {});

			res.json({
				success: true,
				data: {
					gameCode,
					winner,
					winnerAddress: winningAddress,
					tournamentAdvancement,
				},
			});
		} catch (error) {
			res.status(500).json({ success: false, error: error.message });
		}
	}

	async getLeaderboard(req, res) {
		try {
			const { category, limit, offset, search, sortBy, order, minGames } = req.query;
			const leaderboard = await leaderboardService.getLeaderboard({
				category,
				limit: limit ? parseInt(limit, 10) : 50,
				offset: offset ? parseInt(offset, 10) : 0,
				search,
				sortBy,
				order,
				minGames,
			});
			const cacheStatus = leaderboard && leaderboard._cacheHit ? "HIT" : "MISS";
			res.setHeader("X-Cache", cacheStatus);
			res.setHeader("Cache-Control", "public, max-age=30, stale-while-revalidate=60");
			res.json({ success: true, data: leaderboard });
		} catch (error) {
			res.status(error.statusCode || 500).json({ success: false, error: error.message });
		}
	}

	async getRolling24HourVolume(req, res) {
		try {
			const volume = await analyticsService.getRolling24HourVolume();
			res.setHeader("Cache-Control", "public, max-age=60");
			res.json(volume);
		} catch (error) {
			res.status(500).json({ success: false, error: "Failed to fetch 24-hour volume" });
		}
	}

	/**
	 * Aggregates head-to-head rivalry statistics for two players (Issue #834).
	 */
	_summarizeHeadToHead(matches, playerA, playerB) {
		let playerAWins = 0;
		let playerBWins = 0;
		let draws = 0;
		let playerAAsWhiteWins = 0;
		let playerAAsBlackWins = 0;
		let playerBAsWhiteWins = 0;
		let playerBAsBlackWins = 0;
		let netWagerDeltaPlayerA = 0;
		let totalMoves = 0;

		let streakPlayer = null;
		let streakCount = 0;
		let streakEnded = false;

		for (const g of matches) {
			const aIsWhite = g.player_white_address === playerA;
			const wager = Number(g.wager_amount || 0);
			totalMoves += Number(g.move_count || 0);

			let matchWinner = null;
			if (g.is_draw || g.winner === "draw") {
				draws += 1;
			} else if ((aIsWhite && g.winner === "white") || (!aIsWhite && g.winner === "black")) {
				playerAWins += 1;
				if (aIsWhite) playerAAsWhiteWins += 1;
				else playerAAsBlackWins += 1;
				netWagerDeltaPlayerA += wager;
				matchWinner = playerA;
			} else if (g.winner === "white" || g.winner === "black") {
				playerBWins += 1;
				if (aIsWhite) playerBAsBlackWins += 1;
				else playerBAsWhiteWins += 1;
				netWagerDeltaPlayerA -= wager;
				matchWinner = playerB;
			}

			if (!streakEnded) {
				if (!matchWinner) {
					streakEnded = true;
				} else if (streakPlayer === null) {
					streakPlayer = matchWinner;
					streakCount = 1;
				} else if (streakPlayer === matchWinner) {
					streakCount += 1;
				} else {
					streakEnded = true;
				}
			}
		}

		const totalGames = matches.length;
		return {
			playerA,
			playerB,
			totalGames,
			playerAWins,
			playerBWins,
			draws,
			playerAAsWhiteWins,
			playerAAsBlackWins,
			playerBAsWhiteWins,
			playerBAsBlackWins,
			netWagerDeltaPlayerA,
			averageMoveCount: totalGames > 0 ? Math.round((totalMoves / totalGames) * 10) / 10 : 0,
			currentStreak: { player: streakPlayer, count: streakCount },
			recentMatches: matches,
		};
	}

	_orientHeadToHead(payload, playerA, playerB, limit) {
		const recentMatches = (payload.recentMatches || []).slice(0, limit);
		if (payload.playerA === playerA) {
			return {
				playerA,
				playerB,
				totalGames: payload.totalGames,
				playerAWins: payload.playerAWins,
				playerBWins: payload.playerBWins,
				draws: payload.draws,
				playerAAsWhiteWins: payload.playerAAsWhiteWins,
				playerAAsBlackWins: payload.playerAAsBlackWins,
				netWagerDeltaPlayerA: payload.netWagerDeltaPlayerA,
				averageMoveCount: payload.averageMoveCount,
				currentStreak: payload.currentStreak,
				recentMatches,
			};
		}

		return {
			playerA,
			playerB,
			totalGames: payload.totalGames,
			playerAWins: payload.playerBWins,
			playerBWins: payload.playerAWins,
			draws: payload.draws,
			playerAAsWhiteWins: payload.playerBAsWhiteWins ?? 0,
			playerAAsBlackWins: payload.playerBAsBlackWins ?? 0,
			netWagerDeltaPlayerA: payload.netWagerDeltaPlayerA === 0 ? 0 : -payload.netWagerDeltaPlayerA,
			averageMoveCount: payload.averageMoveCount,
			currentStreak: payload.currentStreak,
			recentMatches,
		};
	}

	async getHeadToHeadStats(req, res) {
		try {
			const playerA = typeof req.query.playerA === "string" ? req.query.playerA.trim() : "";
			const playerB = typeof req.query.playerB === "string" ? req.query.playerB.trim() : "";
			if (!playerA || !playerB) {
				return res.status(400).json({ success: false, error: "playerA and playerB are required" });
			}
			if (playerA === playerB) {
				return res.status(400).json({ success: false, error: "playerA and playerB must be different" });
			}

			const rawLimit = Number.parseInt(req.query.limit, 10);
			const limit = Number.isFinite(rawLimit) ? Math.min(25, Math.max(1, rawLimit)) : 10;

			const [canonicalA, canonicalB] = [playerA, playerB].sort();
			const cacheKey = `h2h:${canonicalA}:${canonicalB}`;
			let redis = null;
			try {
				redis = getRedisClient();
			} catch {
				redis = null;
			}

			if (redis && typeof redis.get === "function") {
				try {
					const cached = await redis.get(cacheKey);
					if (cached) {
						const parsed = JSON.parse(cached);
						return res.json({
							success: true,
							data: this._orientHeadToHead(parsed, playerA, playerB, limit),
						});
					}
				} catch {
					// Cache read failure is non-fatal
				}
			}

			const result = await gameModel.getHeadToHeadMatches(canonicalA, canonicalB, 25);
			const matches = Array.isArray(result) ? result : result?.matches || result?.recentMatches || [];
			const canonicalPayload = this._summarizeHeadToHead(matches, canonicalA, canonicalB);

			if (redis && typeof redis.set === "function") {
				try {
					await redis.set(cacheKey, JSON.stringify(canonicalPayload), "EX", 60);
				} catch {
					// Cache write failure is non-fatal
				}
			}

			return res.json({
				success: true,
				data: this._orientHeadToHead(canonicalPayload, playerA, playerB, limit),
			});
		} catch (error) {
			return res.status(500).json({ success: false, error: error.message });
		}
	}
}

const gameController = new GameController();
gameController.MIN_PLY_FOR_DRAW_OFFER = MIN_PLY_FOR_DRAW_OFFER;
gameController.DRAW_OFFER_COOLDOWN_PLIES = DRAW_OFFER_COOLDOWN_PLIES;
gameController.DRAW_OFFER_TTL_MS = DRAW_OFFER_TTL_MS;
module.exports = gameController;
