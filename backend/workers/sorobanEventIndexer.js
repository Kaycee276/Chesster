/**
 * Soroban RPC escrow event indexer (Issue #889).
 *
 * Players can call the escrow contract directly through Freighter
 * (raise_dispute, claim_timeout_victory, emergency_refund, ...). Those
 * transactions never pass through the coordinator, so the PostgreSQL view of a
 * match (`games.escrow_status`, `escrow_settlement_ledger`) can drift from the
 * on-chain state. This worker polls `getEvents` for the escrow contract,
 * decodes the lifecycle events it cares about and reconciles the database.
 *
 * Guarantees:
 *  - At-least-once: the ledger cursor (+ paging token) is persisted in Redis
 *    with a database fallback and only advanced after a page is applied.
 *  - Idempotent: each applied event id is recorded in `soroban_indexed_events`
 *    inside the same Prisma transaction as the reconciliation, so a duplicate
 *    delivery is skipped instead of being applied (or credited) twice.
 *  - Graceful: `stop()` clears the polling timer and waits for an in-flight
 *    poll to finish.
 */
const escrowService = require("../services/escrowService");
const logger = require("../utils/logger");

const CURSOR_ID = "escrow";
const REDIS_CURSOR_KEY = "soroban:indexer:escrow:cursor";
const DEFAULT_POLL_INTERVAL_MS = 10_000;
const DEFAULT_PAGE_LIMIT = 100;
const MAX_BACKOFF_MS = 5 * 60_000;
// Soroban RPC only retains a bounded window of events (~24h by default).
const DEFAULT_LOOKBACK_LEDGERS = 17_280;

function isTransientRpcError(err) {
	const status = err?.response?.status ?? err?.status ?? err?.code;
	if ([429, 500, 502, 503, 504].includes(Number(status))) return true;
	const msg = String(err?.message ?? err ?? "").toLowerCase();
	return (
		msg.includes("timeout") ||
		msg.includes("timed out") ||
		msg.includes("econnreset") ||
		msg.includes("econnrefused") ||
		msg.includes("socket hang up") ||
		msg.includes("network") ||
		msg.includes("rate limit")
	);
}

function isStartLedgerOutOfRange(err) {
	const msg = String(err?.message ?? err ?? "").toLowerCase();
	return msg.includes("startledger must be") || msg.includes("start ledger") || msg.includes("out of range");
}

/** Cursor store backed by Redis with a Prisma (database) fallback. */
function createCursorStore({ redis, prisma, logger: log = logger } = {}) {
	return {
		async load() {
			if (redis && typeof redis.get === "function") {
				try {
					const raw = await redis.get(REDIS_CURSOR_KEY);
					if (raw) {
						const parsed = JSON.parse(raw);
						if (Number.isFinite(parsed?.ledger)) return parsed;
					}
				} catch (err) {
					log.warn?.("[SorobanIndexer] Redis cursor read failed, using database", { error: err.message });
				}
			}
			if (prisma?.sorobanIndexerCursor) {
				try {
					const row = await prisma.sorobanIndexerCursor.findUnique({ where: { id: CURSOR_ID } });
					if (row) return { ledger: row.last_ledger, pagingToken: row.paging_token || null };
				} catch (err) {
					log.warn?.("[SorobanIndexer] Database cursor read failed", { error: err.message });
				}
			}
			return null;
		},

		async save(cursor) {
			const payload = { ledger: cursor.ledger, pagingToken: cursor.pagingToken || null };
			let persisted = false;
			if (redis && typeof redis.set === "function") {
				try {
					await redis.set(REDIS_CURSOR_KEY, JSON.stringify(payload));
					persisted = true;
				} catch (err) {
					log.warn?.("[SorobanIndexer] Redis cursor write failed", { error: err.message });
				}
			}
			if (prisma?.sorobanIndexerCursor) {
				try {
					await prisma.sorobanIndexerCursor.upsert({
						where: { id: CURSOR_ID },
						create: { id: CURSOR_ID, last_ledger: payload.ledger, paging_token: payload.pagingToken },
						update: { last_ledger: payload.ledger, paging_token: payload.pagingToken, updated_at: new Date() },
					});
					persisted = true;
				} catch (err) {
					log.warn?.("[SorobanIndexer] Database cursor write failed", { error: err.message });
				}
			}
			return persisted;
		},
	};
}

/**
 * Apply one decoded event inside a Prisma transaction. Returns false when the
 * event id was already processed (duplicate delivery).
 */
async function applyEvent(tx, event) {
	const already = await tx.sorobanIndexedEvent.findUnique({ where: { event_id: event.id } });
	if (already) return false;

	const { ESCROW_EVENT_TYPES } = escrowService;
	const now = new Date();

	if (event.type === ESCROW_EVENT_TYPES.TOURNAMENT_CANCELLED) {
		if (event.tournamentId) {
			await tx.tournament.updateMany({
				where: { id: event.tournamentId, NOT: { status: "cancelled" } },
				data: { status: "cancelled", cancellation_reason: "cancelled on-chain", updated_at: now },
			});
		}
	} else if (event.matchId) {
		const status = escrowService.escrowStatusForEvent(event.type);
		if (status) {
			const gameUpdate = { escrow_status: status };
			if (status === "settled" && event.txHash) gameUpdate.escrow_resolve_tx = event.txHash;
			await tx.game.updateMany({ where: { game_code: event.matchId }, data: gameUpdate });
		}

		if (
			event.type === ESCROW_EVENT_TYPES.MATCH_SETTLED ||
			event.type === ESCROW_EVENT_TYPES.MATCH_TIMEOUT_CLAIMED
		) {
			// Upsert keyed by match_id: an on-chain settlement is confirmed exactly
			// once. `attempts` is never incremented here, so re-delivery cannot
			// double-credit the ledger.
			const existing = await tx.escrowSettlementLedger.findUnique({ where: { match_id: event.matchId } });
			if (!existing) {
				await tx.escrowSettlementLedger.create({
					data: { match_id: event.matchId, status: "confirmed", tx_hash: event.txHash, updated_at: now },
				});
			} else if (existing.status !== "confirmed") {
				await tx.escrowSettlementLedger.update({
					where: { match_id: event.matchId },
					data: {
						status: "confirmed",
						tx_hash: event.txHash || existing.tx_hash,
						last_error: null,
						version: { increment: 1 },
						updated_at: now,
					},
				});
			}
		}
	}

	await tx.sorobanIndexedEvent.create({
		data: {
			event_id: event.id,
			event_type: event.type,
			match_id: event.matchId || event.tournamentId || null,
			ledger: event.ledger,
			tx_hash: event.txHash,
		},
	});
	return true;
}

class SorobanEventIndexer {
	/**
	 * @param {object} opts
	 * @param {object} opts.rpcServer - rpc.Server (getEvents, getLatestLedger)
	 * @param {string} opts.contractId - Escrow contract address
	 * @param {object} opts.prisma - Prisma client
	 * @param {object} [opts.redis] - Redis client (cursor cache)
	 * @param {object} [opts.cursorStore] - Override cursor persistence
	 * @param {number} [opts.pollIntervalMs]
	 * @param {number} [opts.pageLimit]
	 * @param {number} [opts.startLedger] - First ledger when no cursor exists
	 * @param {object} [opts.logger]
	 */
	constructor({
		rpcServer,
		contractId,
		prisma,
		redis = null,
		cursorStore,
		pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
		pageLimit = DEFAULT_PAGE_LIMIT,
		startLedger = null,
		logger: log = logger,
	} = {}) {
		if (!rpcServer) throw new Error("SorobanEventIndexer requires an rpcServer");
		if (!contractId) throw new Error("SorobanEventIndexer requires a contractId");
		if (!prisma) throw new Error("SorobanEventIndexer requires a prisma client");
		this.rpcServer = rpcServer;
		this.contractId = contractId;
		this.prisma = prisma;
		this.cursorStore = cursorStore || createCursorStore({ redis, prisma, logger: log });
		this.pollIntervalMs = pollIntervalMs;
		this.pageLimit = pageLimit;
		this.initialStartLedger = startLedger;
		this.logger = log;
		this.timer = null;
		this.running = false;
		this.inFlight = null;
		this.consecutiveFailures = 0;
		this.cursor = null;
		this.stats = { processed: 0, duplicates: 0, skipped: 0, polls: 0, errors: 0 };
	}

	async resolveStartCursor() {
		if (this.cursor) return this.cursor;
		const saved = await this.cursorStore.load();
		if (saved) {
			this.cursor = saved;
			return saved;
		}
		let ledger = this.initialStartLedger;
		if (!Number.isFinite(ledger)) {
			const latest = await this.rpcServer.getLatestLedger();
			ledger = Math.max(1, Number(latest.sequence) - DEFAULT_LOOKBACK_LEDGERS);
		}
		// `ledger` is the last processed ledger; polling starts at ledger + 1.
		this.cursor = { ledger: ledger - 1, pagingToken: null };
		return this.cursor;
	}

	buildRequest(cursor) {
		const filters = [{ type: "contract", contractIds: [this.contractId] }];
		if (cursor.pagingToken) {
			return { filters, cursor: cursor.pagingToken, limit: this.pageLimit };
		}
		return { startLedger: cursor.ledger + 1, filters, limit: this.pageLimit };
	}

	/**
	 * Fetch and apply events until the RPC returns a short page. Returns the
	 * number of newly applied events.
	 */
	async pollOnce() {
		this.stats.polls += 1;
		let applied = 0;
		let cursor = await this.resolveStartCursor();

		for (;;) {
			let response;
			try {
				response = await this.rpcServer.getEvents(this.buildRequest(cursor));
			} catch (err) {
				if (!cursor.pagingToken && isStartLedgerOutOfRange(err)) {
					// The saved ledger fell out of RPC retention; restart from the oldest retained window.
					const latest = await this.rpcServer.getLatestLedger();
					cursor = { ledger: Math.max(0, Number(latest.sequence) - DEFAULT_LOOKBACK_LEDGERS), pagingToken: null };
					this.cursor = cursor;
					this.logger.warn?.("[SorobanIndexer] Cursor outside RPC retention; resetting", { ledger: cursor.ledger });
					continue;
				}
				throw err;
			}

			const events = Array.isArray(response?.events) ? response.events : [];
			let lastLedger = cursor.ledger;
			for (const raw of events) {
				const decoded = escrowService.decodeEscrowEvent(raw);
				lastLedger = Math.max(lastLedger, Number(raw.ledger) || 0);
				if (!decoded) {
					this.stats.skipped += 1;
					continue;
				}
				const wasApplied = await this.prisma.$transaction((tx) => applyEvent(tx, decoded));
				if (wasApplied) {
					applied += 1;
					this.stats.processed += 1;
				} else {
					this.stats.duplicates += 1;
				}
			}

			const lastEvent = events[events.length - 1];
			const nextToken = response?.cursor || lastEvent?.pagingToken || lastEvent?.id || cursor.pagingToken;
			cursor = { ledger: lastLedger, pagingToken: nextToken || null };
			this.cursor = cursor;
			await this.cursorStore.save(cursor);

			if (events.length < this.pageLimit) break;
		}

		return applied;
	}

	nextDelay() {
		if (this.consecutiveFailures === 0) return this.pollIntervalMs;
		return Math.min(MAX_BACKOFF_MS, this.pollIntervalMs * 2 ** this.consecutiveFailures);
	}

	scheduleNext() {
		if (!this.running) return;
		this.timer = setTimeout(() => this.tick(), this.nextDelay());
		if (typeof this.timer.unref === "function") this.timer.unref();
	}

	async tick() {
		this.timer = null;
		if (!this.running) return;
		this.inFlight = this.pollOnce()
			.then(() => {
				this.consecutiveFailures = 0;
			})
			.catch((err) => {
				this.stats.errors += 1;
				this.consecutiveFailures += 1;
				const level = isTransientRpcError(err) ? "warn" : "error";
				this.logger[level]?.("[SorobanIndexer] Poll failed", {
					error: err.message,
					transient: isTransientRpcError(err),
					retryInMs: this.nextDelay(),
				});
			})
			.finally(() => {
				this.inFlight = null;
				this.scheduleNext();
			});
		return this.inFlight;
	}

	start() {
		if (this.running) return this;
		this.running = true;
		this.logger.info?.("[SorobanIndexer] Started", { contractId: this.contractId, pollIntervalMs: this.pollIntervalMs });
		this.tick();
		return this;
	}

	async stop() {
		this.running = false;
		if (this.timer) {
			clearTimeout(this.timer);
			this.timer = null;
		}
		if (this.inFlight) {
			await this.inFlight.catch(() => {});
		}
		this.logger.info?.("[SorobanIndexer] Stopped");
	}
}

/**
 * Build an indexer from environment configuration. Returns null when the
 * escrow contract is not configured, or indexing is disabled with
 * SOROBAN_EVENT_INDEXER_ENABLED=false.
 */
function createSorobanEventIndexerFromEnv(overrides = {}) {
	if (String(process.env.SOROBAN_EVENT_INDEXER_ENABLED || "true").toLowerCase() === "false") return null;
	const contractId = overrides.contractId || escrowService.getEscrowContractAddress();
	if (!contractId) return null;

	const { rpc } = require("@stellar/stellar-sdk");
	const rpcServer = overrides.rpcServer || new rpc.Server(escrowService.getRpcUrl());
	const prisma = overrides.prisma || require("../config/prisma");
	let redis = overrides.redis;
	if (redis === undefined) {
		try {
			redis = require("../config/redis").getRedisClient();
		} catch (_) {
			redis = null;
		}
	}
	const pollIntervalMs = Number(process.env.SOROBAN_EVENT_INDEXER_INTERVAL_MS) || DEFAULT_POLL_INTERVAL_MS;
	const startLedger = Number(process.env.SOROBAN_EVENT_INDEXER_START_LEDGER) || null;

	return new SorobanEventIndexer({ rpcServer, contractId, prisma, redis, pollIntervalMs, startLedger, ...overrides });
}

module.exports = {
	SorobanEventIndexer,
	createSorobanEventIndexerFromEnv,
	createCursorStore,
	applyEvent,
	isTransientRpcError,
	REDIS_CURSOR_KEY,
	CURSOR_ID,
	DEFAULT_POLL_INTERVAL_MS,
	DEFAULT_PAGE_LIMIT,
};
