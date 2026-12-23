const { Readable } = require("stream");
const zlib = require("zlib");
const { S3Client, PutObjectCommand } = require("@aws-sdk/client-s3");
const supabase = require("../config/supabase");

const ARCHIVE_BATCH_SIZE = 5000;
const DEFAULT_PARTITION_MONTHS_AHEAD = 2;
const MAX_PARTITION_MONTHS_AHEAD = 24;
const DEFAULT_PARTITION_RETENTION_MONTHS = 6;
const MAX_PARTITION_RETENTION_MONTHS = 1200;
const YEAR_MONTH_PATTERN = /^([1-9]\d{3})_(0[1-9]|1[0-2])$/;

const { prepareMoveArchive, restoreArchivedMoves } = require("./moveArchive");

const MOVE_ARCHIVE_ELIGIBILITY = `g.status IN ('finished', 'completed')
  AND COALESCE(g.ended_at, g.updated_at) < $1 AND g.updated_at < $1
  AND g.deleted_at IS NULL AND g.moves_archived_at IS NULL
  AND NOT COALESCE(g.cheat_flagged, false)
  AND NOT EXISTS (SELECT 1 FROM public.player_flags f WHERE f.game_id = g.id AND f.status = 'pending')
  AND EXISTS (SELECT 1 FROM public.moves m WHERE m.game_id = g.id)`;

function assertValidDate(date, message) {
  if (!(date instanceof Date) || Number.isNaN(date.valueOf())) throw new Error(message);
}

/** First instant of the UTC month `offset` months away from `date`. */
function utcMonthStart(date, offset = 0) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1));
}

function movePartitionName(monthStart) {
  return `moves_${monthStart.getUTCFullYear()}_${String(monthStart.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Partition names expected for the current month and `monthsAhead` months after it. */
function upcomingMovePartitionNames(referenceDate, monthsAhead = DEFAULT_PARTITION_MONTHS_AHEAD) {
  assertValidDate(referenceDate, "A valid partition reference date is required");
  if (!Number.isInteger(monthsAhead) || monthsAhead < 0 || monthsAhead > MAX_PARTITION_MONTHS_AHEAD) {
    throw new Error(`monthsAhead must be an integer from 0 to ${MAX_PARTITION_MONTHS_AHEAD}`);
  }
  return Array.from({ length: monthsAhead + 1 }, (_, offset) =>
    movePartitionName(utcMonthStart(referenceDate, offset)));
}

/**
 * IDs of games whose rows in a partition are not fully preserved. `is_archived`
 * alone is only a retention mark set while moves are still live, so every row
 * must also be present in the game's stored move archive.
 */
async function findUnarchivedPartitionGames(client, partition) {
  const { rows: groups } = await client.query(
    `SELECT game_id, array_agg(id::text) AS move_ids FROM public."${partition}" GROUP BY game_id`,
  );
  if (!groups.length) return [];
  const { rows: games } = await client.query(
    "SELECT * FROM public.games WHERE id = ANY($1::uuid[])",
    [groups.map((group) => group.game_id).filter(Boolean)],
  );
  const gamesById = new Map(games.map((game) => [game.id, game]));

  return groups.filter(({ game_id: gameId, move_ids: moveIds }) => {
    const game = gamesById.get(gameId);
    if (!game || game.is_archived !== true || !game.moves_archived_at) return true;
    try {
      const archivedIds = new Set(restoreArchivedMoves(game, []).map((move) => move.id));
      return !moveIds.every((id) => archivedIds.has(id));
    } catch (_) {
      return true; // A corrupt archive is not a verified copy.
    }
  }).map((group) => group.game_id);
}

function gzipJson(value) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const gzip = zlib.createGzip();
    gzip.on("data", (chunk) => chunks.push(chunk));
    gzip.on("end", () => resolve(Buffer.concat(chunks)));
    gzip.on("error", reject);
    Readable.from([JSON.stringify(value)]).pipe(gzip);
  });
}

class SupabaseArchiveRepository {
  constructor(client = supabase) {
    this.client = client;
  }

  async fetchBatch(cutoffDate, limit = ARCHIVE_BATCH_SIZE) {
    let gamesQuery = this.client
      .from("games")
      .select("*")
      .in("status", ["finished", "completed"])
      .lt("updated_at", cutoffDate.toISOString())
      .order("updated_at", { ascending: true })
      .limit(limit);
    // Soft-delete / retention filters (#471): never archive deleted or
    // already-archived rows. Guarded for query-builder compat in tests.
    if (gamesQuery && typeof gamesQuery.is === "function") {
      gamesQuery = gamesQuery.is("deleted_at", null);
    }
    if (gamesQuery && typeof gamesQuery.eq === "function") {
      gamesQuery = gamesQuery.eq("is_archived", false);
    }

    const { data: games, error: gamesError } = await gamesQuery;

    if (gamesError) throw gamesError;
    if (!games?.length) return [];

    // Never archive soft-deleted / already-archived rows even if the
    // underlying store lacks the columns (defensive JS filter).
    const eligible = games.filter((g) => !g.deleted_at && !g.is_archived);
    if (!eligible.length) return [];

    // Never archive games with open disputes / cheat flags under review.
    let disputableIds = new Set();
    try {
      const flagQuery = this.client.from("player_flags").select("game_id").eq("status", "pending");
      const flagResult = await flagQuery;
      const flags = flagResult?.data || [];
      disputableIds = new Set(flags.map((f) => f.game_id));
    } catch (_) {
      // If flags table is unavailable, proceed without dispute exclusion.
    }
    const archivable = eligible.filter((g) => !disputableIds.has(g.id));
    if (!archivable.length) return [];

    const gameIds = archivable.map((game) => game.id);
    const gameCodes = archivable.map((game) => game.game_code);
    const [movesResult, auditResult, chatResult] = await Promise.all([
      this.client.from("moves").select("*").in("game_id", gameIds).order("move_number"),
      this.client.from("match_audit_logs").select("*").in("game_id", gameIds).order("created_at"),
      this.client.from("chat_messages").select("*").in("game_code", gameCodes).order("created_at"),
    ]);

    for (const result of [movesResult, auditResult, chatResult]) {
      if (result.error) throw result.error;
    }

    return archivable.map((game) => ({
      ...game,
      moves: (movesResult.data || []).filter((move) => move.game_id === game.id),
      auditLogs: (auditResult.data || []).filter((entry) => entry.game_id === game.id),
      chatMessages: (chatResult.data || []).filter((message) => message.game_code === game.game_code),
    }));
  }

  async purge(gameIds, cutoffDate) {
    const { data, error } = await this.client.rpc("purge_archived_games", {
      p_game_ids: gameIds,
      p_cutoff_date: cutoffDate.toISOString(),
    });
    if (error) throw error;
    return data;
  }
}

class ArchivalService {
  constructor({ repository, s3Client, now, db = supabase, coldStorageService = null } = {}) {
    this.repository = repository || new SupabaseArchiveRepository();
    this.s3Client = s3Client || null;
    this.now = now || (() => new Date());
    this.db = db;
    this.coldStorageService = coldStorageService;
  }

  async offloadArchivedGames(options = {}) {
    const service = this.coldStorageService || require("./coldStorageService");
    return service.exportArchivedGames(options);
  }

  async maybeOffloadArchivedGames(offloadToColdStorage, options) {
    const shouldOffload =
      offloadToColdStorage === true ||
      (offloadToColdStorage === undefined && Boolean(this.coldStorageService));
    if (!shouldOffload) return null;
    return this.offloadArchivedGames(options);
  }

  /** Provision current + two upcoming UTC months, including December rollover. */
  async ensureMonthlyPartitionsExist(referenceDate = this.now()) {
    const { success, partitions } = await this.ensureUpcomingMovePartitions(
      DEFAULT_PARTITION_MONTHS_AHEAD,
      referenceDate,
    );
    return { success, partitions };
  }

  /**
   * Provision the current UTC month and `monthsAhead` months after it.
   * Rows already caught by moves_default are relocated before attaching,
   * which `CREATE TABLE ... PARTITION OF` alone would reject.
   */
  async ensureUpcomingMovePartitions(monthsAhead = DEFAULT_PARTITION_MONTHS_AHEAD, referenceDate = this.now()) {
    const partitions = upcomingMovePartitionNames(referenceDate, monthsAhead);
    const created = [];
    const client = await this.db.getPool().connect();
    try {
      await client.query("BEGIN");
      // Serialize maintenance across backend instances on one transaction lock.
      await client.query("SELECT pg_advisory_xact_lock(652, 1)");
      const { rows } = await client.query(
        "SELECT 1 FROM pg_partitioned_table WHERE partrelid = 'public.moves'::regclass",
      );
      if (!rows.length) throw new Error("Apply moves partition migration 031 before provisioning partitions");

      for (const [offset, name] of partitions.entries()) {
        const start = utcMonthStart(referenceDate, offset);
        const end = utcMonthStart(referenceDate, offset + 1);
        const existing = await client.query(
          "SELECT 1 FROM pg_inherits WHERE inhparent = 'public.moves'::regclass AND inhrelid = to_regclass($1)",
          [`public.${name}`],
        );
        if (!existing.rows.length) {
          // Lock writes while draining the fallback, then attach atomically.
          // Bounds and identifiers come only from validated UTC dates.
          await client.query("LOCK TABLE public.moves IN ACCESS EXCLUSIVE MODE");
          await client.query(`CREATE TABLE public."${name}" (LIKE public.moves INCLUDING ALL)`);
          await client.query(`ALTER TABLE public."${name}" ENABLE ROW LEVEL SECURITY`);
          await client.query(
            `WITH relocated AS (DELETE FROM public.moves_default WHERE created_at >= $1 AND created_at < $2 RETURNING *)
             INSERT INTO public."${name}" SELECT * FROM relocated`,
            [start.toISOString(), end.toISOString()],
          );
          await client.query(
            `ALTER TABLE public.moves ATTACH PARTITION public."${name}"
             FOR VALUES FROM ('${start.toISOString()}') TO ('${end.toISOString()}')`,
          );
          created.push(name);
        }
      }
      await client.query("COMMIT");
      return { success: true, partitions, created };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  /** Attached `moves_YYYY_MM` partitions older than the retention window, as `YYYY_MM`. */
  async listExpiredMovePartitions({ retentionMonths = DEFAULT_PARTITION_RETENTION_MONTHS, referenceDate = this.now() } = {}) {
    const cutoff = this.partitionRetentionCutoff(retentionMonths, referenceDate);
    const { rows } = await this.db.getPool().query(
      `SELECT c.relname AS name FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
       WHERE i.inhparent = 'public.moves'::regclass ORDER BY c.relname`,
    );
    const oldestRetained = movePartitionName(cutoff);
    return rows
      .map((row) => row.name)
      .filter((name) => YEAR_MONTH_PATTERN.test(name.slice("moves_".length)) && name < oldestRetained)
      .map((name) => name.slice("moves_".length));
  }

  partitionRetentionCutoff(retentionMonths, referenceDate) {
    assertValidDate(referenceDate, "A valid partition reference date is required");
    if (!Number.isInteger(retentionMonths) || retentionMonths < 1 || retentionMonths > MAX_PARTITION_RETENTION_MONTHS) {
      throw new Error(`retentionMonths must be an integer from 1 to ${MAX_PARTITION_RETENTION_MONTHS}`);
    }
    return utcMonthStart(referenceDate, -retentionMonths);
  }

  /**
   * Detach an expired `moves_YYYY_MM` partition once all of its rows are
   * verified as archived. The detached table is kept, never dropped.
   *
   * This is a plain DETACH in one transaction: PostgreSQL rejects
   * DETACH ... CONCURRENTLY while `moves_default` exists. A short lock_timeout
   * makes it give up, to be retried later, instead of queueing live inserts.
   */
  async detachArchivedPartition(yearMonth, { retentionMonths = DEFAULT_PARTITION_RETENTION_MONTHS, referenceDate = this.now() } = {}) {
    const match = typeof yearMonth === "string" && YEAR_MONTH_PATTERN.exec(yearMonth);
    if (!match) throw new Error("yearMonth must be a string in YYYY_MM format");
    const monthStart = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
    const partition = movePartitionName(monthStart);
    if (monthStart >= this.partitionRetentionCutoff(retentionMonths, referenceDate)) {
      return { detached: false, partition, reason: "within_retention" };
    }

    const client = await this.db.getPool().connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout = '2s'");
      await client.query("SET LOCAL statement_timeout = '15s'");
      await client.query("SELECT pg_advisory_xact_lock(652, 1)");

      let result;
      const { rows: attached } = await client.query(
        "SELECT 1 FROM pg_inherits WHERE inhparent = 'public.moves'::regclass AND inhrelid = to_regclass($1)",
        [`public.${partition}`],
      );
      if (!attached.length) {
        result = { detached: false, partition, reason: "not_attached" };
      } else {
        // Block writes to the old month only while its rows are verified.
        await client.query(`LOCK TABLE public."${partition}" IN SHARE MODE`);
        const unarchived = await findUnarchivedPartitionGames(client, partition);
        if (unarchived.length) {
          result = { detached: false, partition, reason: "unarchived_games", gameIds: unarchived };
        } else {
          await client.query(`ALTER TABLE public.moves DETACH PARTITION public."${partition}"`);
          result = { detached: true, partition };
        }
      }
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  /** Preserve move rows on the parent before pruning old terminal games. */
  async archiveOldGameMoves({
    olderThanDays = 90,
    batchSize = 500,
    dryRun = false,
    offloadToColdStorage,
    coldStorageOptions = {},
  } = {}) {
    if (!Number.isInteger(olderThanDays) || olderThanDays < 1 || olderThanDays > 36500) {
      throw new Error("olderThanDays must be an integer from 1 to 36500");
    }
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 5000) {
      throw new Error("batchSize must be an integer from 1 to 5000");
    }
    if (typeof dryRun !== "boolean") throw new Error("dryRun must be a boolean");
    const now = this.now();
    if (!(now instanceof Date) || Number.isNaN(now.valueOf())) throw new Error("A valid archival reference date is required");
    const cutoff = new Date(now.valueOf() - olderThanDays * 86400000);
    const pool = this.db.getPool();
    const { rows } = await pool.query(
      `SELECT g.* FROM public.games g WHERE ${MOVE_ARCHIVE_ELIGIBILITY}
       ORDER BY COALESCE(g.ended_at, g.updated_at), g.id LIMIT $2`,
      [cutoff.toISOString(), batchSize],
    );
    if (dryRun) return { candidates: rows.length, processed: 0, movesPruned: 0, skipped: 0, dryRun, gameIds: rows.map((game) => game.id) };
    let processed = 0;
    let movesPruned = 0;
    let skipped = 0;
    for (const candidate of rows) {
      const result = await this.archiveMoveGame(pool, candidate.id, cutoff, now);
      processed += result.processed;
      movesPruned += result.movesPruned;
      skipped += result.skipped;
    }
    const coldStorage = dryRun
      ? null
      : await this.maybeOffloadArchivedGames(offloadToColdStorage, {
          olderThanDays: 180,
          batchSize: Math.min(batchSize, 500),
          ...coldStorageOptions,
        });
    return {
      candidates: rows.length,
      processed,
      movesPruned,
      skipped,
      dryRun,
      ...(coldStorage ? { coldStorage } : {}),
    };
  }

  async archiveMoveGame(pool, gameId, cutoff, archivedAt) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout = '2s'");
      await client.query("SET LOCAL statement_timeout = '15s'");
      // The parent FOR UPDATE lock also blocks new FK-linked move inserts.
      const { rows: games } = await client.query(
        `SELECT g.* FROM public.games g WHERE g.id = $2 AND ${MOVE_ARCHIVE_ELIGIBILITY}
         FOR UPDATE OF g SKIP LOCKED`,
        [cutoff.toISOString(), gameId],
      );
      if (!games.length) {
        await client.query("COMMIT");
        return { processed: 0, movesPruned: 0, skipped: 1 };
      }
      const game = games[0];
      const { rows: moves } = await client.query(
        "SELECT * FROM public.moves WHERE game_id = $1 ORDER BY move_number FOR UPDATE",
        [gameId],
      );
      const archive = await prepareMoveArchive(game, moves);
      if (!archive) {
        await client.query("COMMIT");
        return { processed: 0, movesPruned: 0, skipped: 1 };
      }
      const saved = await client.query(
        "UPDATE public.games SET pgn = $2, move_archive = $3, moves_archived_at = $4 WHERE id = $1 RETURNING *",
        [gameId, archive.pgn, archive.moveArchive, archivedAt.toISOString()],
      );
      if (saved.rows.length !== 1 || saved.rows[0].pgn !== archive.pgn ||
          JSON.stringify(restoreArchivedMoves(saved.rows[0], [])) !== JSON.stringify(moves)) throw new Error("Move archive read-back verification failed");
      const deleted = await client.query("DELETE FROM public.moves WHERE game_id = $1", [gameId]);
      if (deleted.rowCount !== moves.length) throw new Error("Move count changed during archival");
      await client.query("COMMIT");
      return { processed: 1, movesPruned: deleted.rowCount, skipped: 0 };
    } catch (error) {
      try { await client.query("ROLLBACK"); }
      catch (rollbackError) { throw new AggregateError([error, rollbackError], "Move archival and rollback failed"); }
      throw error;
    } finally {
      client.release();
    }
  }

  getS3Client() {
    if (this.s3Client) return this.s3Client;
    const config = { region: process.env.AWS_REGION || "us-east-1" };
    if (process.env.ARCHIVE_S3_ENDPOINT) {
      config.endpoint = process.env.ARCHIVE_S3_ENDPOINT;
      config.forcePathStyle = true;
    }
    this.s3Client = new S3Client(config);
    return this.s3Client;
  }

  async archiveOldGames(cutoffDate, options = {}) {
    if (!(cutoffDate instanceof Date) || Number.isNaN(cutoffDate.valueOf())) {
      throw new Error("A valid archival cutoff date is required");
    }

    const bucket = process.env.ARCHIVE_S3_BUCKET;
    if (!bucket) throw new Error("ARCHIVE_S3_BUCKET is required");

    let archived = 0;
    let batchNumber = 0;
    const archives = [];

    while (true) {
      const games = await this.repository.fetchBatch(cutoffDate, ARCHIVE_BATCH_SIZE);
      if (games.length === 0) break;

      const generatedAt = this.now();
      const year = String(generatedAt.getUTCFullYear());
      const month = String(generatedAt.getUTCMonth() + 1).padStart(2, "0");
      const key = `games/${year}/${month}/games-${generatedAt.getTime()}-${batchNumber}.json.gz`;
      const body = await gzipJson({
        schemaVersion: 1,
        generatedAt: generatedAt.toISOString(),
        cutoffDate: cutoffDate.toISOString(),
        games,
      });

      await this.getS3Client().send(new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentType: "application/json",
        ContentEncoding: "gzip",
      }));

      const purged = await this.repository.purge(
        games.map((game) => game.id),
        cutoffDate,
      );
      if (purged !== games.length) {
        throw new Error(`Archived ${games.length} games but purged ${purged}`);
      }
      archived += games.length;
      archives.push({ key, records: games.length, bytes: body.length });
      batchNumber += 1;

      if (games.length < ARCHIVE_BATCH_SIZE) break;
    }

    const coldStorage = await this.maybeOffloadArchivedGames(options.offloadToColdStorage, {
      cutoffDate,
      batchSize: ARCHIVE_BATCH_SIZE,
      ...(options.coldStorageOptions || {}),
    });
    return {
      success: true,
      archived,
      archives,
      ...(coldStorage ? { coldStorage } : {}),
    };
  }

  async purgeExpiredSoftDeletedGames(retentionDays = 90, batchSize = 500) {
    if (!(retentionDays > 0)) throw new Error("Retention days must be positive");
    if (!(batchSize > 0)) throw new Error("Batch size must be positive");

    const cutoffDate = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
    const cutoffISOString = cutoffDate.toISOString();
    let totalDeleted = 0;

    while (true) {
      const expiredGames = await this.db.from("games")
        .select("id")
        .not("deleted_at", "is", null)
        .lt("deleted_at", cutoffISOString)
        .limit(batchSize);

      if (expiredGames.error) throw expiredGames.error;
      if (!expiredGames.data?.length) break;

      const gameIds = expiredGames.data.map((g) => g.id);

      if (this.db.prisma && this.db.prisma.$transaction) {
        await this.db.prisma.$transaction([
          this.db.prisma.move.deleteMany({ where: { game_id: { in: gameIds } } }),
          this.db.prisma.matchAuditLog.deleteMany({ where: { game_id: { in: gameIds } } }),
          this.db.prisma.game.deleteMany({ where: { id: { in: gameIds } } }),
        ]);
      }

      totalDeleted += gameIds.length;
      if (gameIds.length < batchSize) break;
    }

    return totalDeleted;
  }
}

module.exports = new ArchivalService();
module.exports.ArchivalService = ArchivalService;
module.exports.SupabaseArchiveRepository = SupabaseArchiveRepository;
module.exports.ARCHIVE_BATCH_SIZE = ARCHIVE_BATCH_SIZE;
module.exports.upcomingMovePartitionNames = upcomingMovePartitionNames;
module.exports.gzipJson = gzipJson;
