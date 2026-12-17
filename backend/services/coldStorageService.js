const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { StringDecoder } = require("string_decoder");
const { Readable, Transform, Writable } = require("stream");
const { pipeline } = require("stream/promises");
const zlib = require("zlib");
const {
  S3Client,
  PutObjectCommand,
  HeadObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} = require("@aws-sdk/client-s3");
const defaultDb = require("../config/db");

const SCHEMA_VERSION = 1;
const DEFAULT_BATCH_SIZE = 500;
const DEFAULT_OLDER_THAN_DAYS = 180;
const MAX_BATCH_SIZE = 5000;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

function validatePositiveInteger(value, name, max) {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`${name} must be an integer from 1 to ${max}`);
  }
}

function normalizeDate(value, name) {
  const date = value instanceof Date ? value : new Date(value);
  if (!(date instanceof Date) || Number.isNaN(date.valueOf())) {
    throw new Error(`${name} must be a valid date`);
  }
  return date;
}

function buildArchiveObjectKey(date, timestamp = date.getTime()) {
  const generatedAt = normalizeDate(date, "archive date");
  const year = String(generatedAt.getUTCFullYear());
  const month = String(generatedAt.getUTCMonth() + 1).padStart(2, "0");
  return `archives/games/${year}/${month}/batch-${timestamp}.ndjson.gz`;
}

function manifestKeyFor(objectKey) {
  if (typeof objectKey !== "string" || !objectKey.trim()) {
    throw new Error("objectKey is required");
  }
  const normalized = objectKey.trim().replace(/^\/+/, "");
  if (normalized.endsWith(".manifest.json")) {
    return normalized;
  }
  if (normalized.endsWith(".ndjson.gz")) {
    return normalized.slice(0, -".ndjson.gz".length) + ".manifest.json";
  }
  return normalized + ".manifest.json";
}

function archiveKeyFromManifestKey(objectKey) {
  const normalized = objectKey.trim().replace(/^\/+/, "");
  if (!normalized.endsWith(".manifest.json")) return normalized;
  const base = normalized.slice(0, -".manifest.json".length);
  if (base.endsWith(".ndjson.gz") || base.endsWith(".ndjson")) return base;
  return base + ".ndjson.gz";
}

function resolveObjectLocation(objectKey, defaultBucket) {
  if (typeof objectKey !== "string" || !objectKey.trim()) {
    throw new Error("objectKey is required");
  }

  let bucket = defaultBucket || null;
  let key = objectKey.trim();
  const fullS3Match = key.match(/^s3:\/\/([^/]+)\/(.+)$/);
  if (fullS3Match) {
    bucket = fullS3Match[1];
    key = fullS3Match[2];
  }

  key = key.replace(/^\/+/, "");
  if (!key) throw new Error("objectKey is required");
  if (key.endsWith(".manifest.json")) {
    key = archiveKeyFromManifestKey(key);
  }
  if (!bucket) {
    throw new Error("ARCHIVE_S3_BUCKET is required or objectKey must use an s3:// URI");
  }

  return { bucket, key };
}

function deriveArchiveTimestamp(row) {
  const value = row?.archived_at ?? row?.updated_at ?? row?.created_at;
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.valueOf()) ? null : date.toISOString();
}

function deriveTimestampBounds(rows) {
  let minTimestamp = null;
  let maxTimestamp = null;
  for (const row of rows) {
    const timestamp = deriveArchiveTimestamp(row);
    if (!timestamp) continue;
    if (!minTimestamp || timestamp < minTimestamp) minTimestamp = timestamp;
    if (!maxTimestamp || timestamp > maxTimestamp) maxTimestamp = timestamp;
  }
  return { minTimestamp, maxTimestamp };
}

function jsonReplacer(_key, value) {
  return typeof value === "bigint" ? value.toString() : value;
}

function isReadableStream(value) {
  return Boolean(
    value &&
      typeof value === "object" &&
      (typeof value.pipe === "function" || typeof value[Symbol.asyncIterator] === "function")
  );
}

async function readBodyToBuffer(body) {
  if (body == null) return Buffer.alloc(0);
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (typeof body === "string") return Buffer.from(body);
  if (typeof body.transformToByteArray === "function") {
    return Buffer.from(await body.transformToByteArray());
  }
  if (isReadableStream(body)) {
    const chunks = [];
    for await (const chunk of body) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
  throw new Error("Unsupported S3 response body");
}

class NdjsonRecordParser extends Writable {
  constructor(onRecord) {
    super();
    this.onRecord = onRecord;
    this.decoder = new StringDecoder("utf8");
    this.remainder = "";
  }

  _consumeLine(line) {
    const trimmed = line.replace(/\r$/, "");
    if (trimmed.trim()) this.onRecord(trimmed);
  }

  _write(chunk, _encoding, callback) {
    try {
      this.remainder += this.decoder.write(chunk);
      let newlineIndex = this.remainder.indexOf("\n");
      while (newlineIndex !== -1) {
        this._consumeLine(this.remainder.slice(0, newlineIndex));
        this.remainder = this.remainder.slice(newlineIndex + 1);
        newlineIndex = this.remainder.indexOf("\n");
      }
      callback();
    } catch (error) {
      callback(error);
    }
  }

  _final(callback) {
    try {
      this.remainder += this.decoder.end();
      if (this.remainder) this._consumeLine(this.remainder);
      callback();
    } catch (error) {
      callback(error);
    }
  }
}

function extractGameRecord(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new Error("Archive contains a malformed NDJSON record");
  }
  if (record.schema_version !== undefined && Number(record.schema_version) !== SCHEMA_VERSION) {
    throw new Error(`Unsupported archive schema_version: ${record.schema_version}`);
  }

  const candidate =
    record.game && typeof record.game === "object" && !Array.isArray(record.game)
      ? record.game
      : record;
  const { schema_version: _schemaVersion, ...game } = candidate;

  if (typeof game.game_code !== "string" || !game.game_code) {
    throw new Error("Archive record is missing game_code");
  }
  return game;
}

async function streamRowsToGzipFile(rows, filePath) {
  const hash = crypto.createHash("sha256");
  let sizeBytes = 0;

  async function* ndjsonSource() {
    for (const game of rows) {
      const record = { ...game, schema_version: SCHEMA_VERSION };
      yield JSON.stringify(record, jsonReplacer) + "\n";
    }
  }

  const hashTap = new Transform({
    transform(chunk, _encoding, callback) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      hash.update(buffer);
      sizeBytes += buffer.length;
      callback(null, buffer);
    },
  });

  await pipeline(
    Readable.from(ndjsonSource()),
    zlib.createGzip({ level: 6 }),
    hashTap,
    fs.createWriteStream(filePath)
  );

  return { sha256: hash.digest("hex"), sizeBytes };
}

async function streamBodyToFileAndHash(body, filePath) {
  const hash = crypto.createHash("sha256");
  let sizeBytes = 0;

  if (!isReadableStream(body)) {
    const buffer = await readBodyToBuffer(body);
    hash.update(buffer);
    sizeBytes = buffer.length;
    await fs.promises.writeFile(filePath, buffer);
    return { sha256: hash.digest("hex"), sizeBytes };
  }

  const hashTap = new Transform({
    transform(chunk, _encoding, callback) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      hash.update(buffer);
      sizeBytes += buffer.length;
      callback(null, buffer);
    },
  });

  await pipeline(body, hashTap, fs.createWriteStream(filePath));
  return { sha256: hash.digest("hex"), sizeBytes };
}

function validateManifest(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("Archive manifest is malformed");
  }
  if (Number(manifest.schema_version) !== SCHEMA_VERSION) {
    throw new Error(`Unsupported archive manifest schema_version: ${manifest.schema_version}`);
  }
  const digest = String(manifest.sha256 || manifest.archive_sha256 || "").toLowerCase();
  if (!SHA256_HEX_RE.test(digest)) {
    throw new Error("Archive manifest is missing a valid SHA-256 digest");
  }
  if (
    manifest.record_count !== undefined &&
    (!Number.isInteger(Number(manifest.record_count)) || Number(manifest.record_count) < 0)
  ) {
    throw new Error("Archive manifest has an invalid record_count");
  }
  return digest;
}

function verifyHeadObject(head, { sizeBytes, sha256Base64 }) {
  if (!head || typeof head !== "object") {
    throw new Error("S3 HeadObject verification failed");
  }

  const remoteChecksum = head.ChecksumSHA256
    ? String(head.ChecksumSHA256).replace(/^"|"$/g, "")
    : null;
  if (remoteChecksum && remoteChecksum !== sha256Base64) {
    throw new Error("Uploaded archive checksum does not match the manifest");
  }

  if (
    head.ContentLength !== undefined &&
    head.ContentLength !== null &&
    Number(head.ContentLength) !== sizeBytes
  ) {
    throw new Error("Uploaded archive size does not match the local archive");
  }
}

class ColdStorageService {
  constructor({ db = defaultDb, s3Client = null, now = () => new Date() } = {}) {
    this.db = db;
    this.s3Client = s3Client;
    this.now = now;
    this.exportArchivedGames = this.exportArchivedGames.bind(this);
    this.exportArchivedGamesToColdStorage = this.exportArchivedGames;
    this.exportToColdStorage = this.exportArchivedGames;
    this.restoreGameFromColdStorage = this.restoreGameFromColdStorage.bind(this);
  }

  getPool() {
    if (this.db && typeof this.db.getPool === "function") return this.db.getPool();
    if (this.db && typeof this.db.query === "function") return this.db;
    throw new Error("A PostgreSQL pool is required for cold-storage operations");
  }

  getS3Client() {
    if (this.s3Client) return this.s3Client;
    const endpoint = process.env.AWS_S3_ENDPOINT || process.env.ARCHIVE_S3_ENDPOINT;
    const config = { region: process.env.AWS_REGION || "us-east-1" };
    if (endpoint) {
      config.endpoint = endpoint;
      config.forcePathStyle = true;
    }
    this.s3Client = new S3Client(config);
    return this.s3Client;
  }

  resolveBucket(bucket) {
    const resolved = bucket || process.env.ARCHIVE_S3_BUCKET;
    if (!resolved) throw new Error("ARCHIVE_S3_BUCKET is required");
    return resolved;
  }

  async deleteUploadedObjects(bucket, keys) {
    if (!keys.length) return;
    const s3 = this.getS3Client();
    for (const key of keys) {
      try {
        await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
      } catch (_) {
        // Best-effort cleanup after a failed upload or verification.
      }
    }
  }

  async revertOffloadedRows(pool, gameIds, archiveKey) {
    if (!gameIds.length) return;
    try {
      await pool.query(
        `UPDATE public.games
         SET archival_status = 'archived', archive_object_key = NULL
         WHERE id = ANY($1::uuid[]) AND archive_object_key = $2`,
        [gameIds, archiveKey]
      );
    } catch (_) {
      // Preserve the original failure while rolling back best-effort.
    }
  }

  async exportArchivedGames(options = {}) {
    const {
      olderThanDays = DEFAULT_OLDER_THAN_DAYS,
      batchSize = DEFAULT_BATCH_SIZE,
      cutoffDate = null,
      dryRun = false,
      bucket = null,
    } = options;

    validatePositiveInteger(olderThanDays, "olderThanDays", 36500);
    validatePositiveInteger(batchSize, "batchSize", MAX_BATCH_SIZE);
    if (typeof dryRun !== "boolean") throw new Error("dryRun must be a boolean");

    const nowValue = normalizeDate(this.now(), "archival reference date");
    const cutoff = cutoffDate
      ? normalizeDate(cutoffDate, "cutoffDate")
      : new Date(nowValue.valueOf() - olderThanDays * 86400000);
    const resolvedBucket = dryRun ? bucket || process.env.ARCHIVE_S3_BUCKET || null : this.resolveBucket(bucket);
    const pool = this.getPool();

    const { rows = [] } = await pool.query(
      `SELECT g.*
       FROM public.games g
       WHERE g.is_archived = TRUE
         AND g.archived_at IS NOT NULL
         AND g.archived_at < $1
         AND g.archival_status = 'archived'
       ORDER BY g.archived_at ASC, g.id ASC
       LIMIT $2`,
      [cutoff.toISOString(), batchSize]
    );

    if (!rows.length) {
      return {
        success: true,
        dryRun,
        recordCount: 0,
        offloaded: 0,
        archiveKey: null,
        manifestKey: null,
        bucket: resolvedBucket,
        hasMore: false,
      };
    }

    const { minTimestamp, maxTimestamp } = deriveTimestampBounds(rows);
    const gameIds = rows.map((row) => row.id);

    if (dryRun) {
      return {
        success: true,
        dryRun: true,
        recordCount: rows.length,
        offloaded: 0,
        gameIds,
        gameCodes: rows.map((row) => row.game_code),
        cutoffDate: cutoff.toISOString(),
        minTimestamp,
        maxTimestamp,
        hasMore: rows.length === batchSize,
      };
    }

    const timestamp = nowValue.getTime();
    const archiveKey = buildArchiveObjectKey(nowValue, timestamp);
    const manifestKey = manifestKeyFor(archiveKey);
    const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "chesster-cold-archive-"));
    const archivePath = path.join(tempDir, "batch.ndjson.gz");
    const uploadedKeys = [];
    let updateAttempted = false;

    try {
      const archive = await streamRowsToGzipFile(rows, archivePath);
      const manifest = {
        schema_version: SCHEMA_VERSION,
        archive_object_key: archiveKey,
        manifest_object_key: manifestKey,
        generated_at: nowValue.toISOString(),
        cutoff_date: cutoff.toISOString(),
        record_count: rows.length,
        min_timestamp: minTimestamp,
        max_timestamp: maxTimestamp,
        min_archived_at: minTimestamp,
        max_archived_at: maxTimestamp,
        sha256: archive.sha256,
        size_bytes: archive.sizeBytes,
        content_type: "application/x-ndjson",
        content_encoding: "gzip",
      };
      const sha256Base64 = Buffer.from(archive.sha256, "hex").toString("base64");
      const s3 = this.getS3Client();

      await s3.send(
        new PutObjectCommand({
          Bucket: resolvedBucket,
          Key: archiveKey,
          Body: fs.createReadStream(archivePath),
          ContentLength: archive.sizeBytes,
          ContentType: "application/x-ndjson",
          ContentEncoding: "gzip",
          ChecksumSHA256: sha256Base64,
        })
      );
      uploadedKeys.push(archiveKey);

      await s3.send(
        new PutObjectCommand({
          Bucket: resolvedBucket,
          Key: manifestKey,
          Body: JSON.stringify(manifest),
          ContentType: "application/json",
        })
      );
      uploadedKeys.push(manifestKey);

      const head = await s3.send(
        new HeadObjectCommand({
          Bucket: resolvedBucket,
          Key: archiveKey,
          ChecksumMode: "ENABLED",
        })
      );
      verifyHeadObject(head, { sizeBytes: archive.sizeBytes, sha256Base64 });

      updateAttempted = true;
      const updateResult = await pool.query(
        `UPDATE public.games
         SET archival_status = 'offloaded', archive_object_key = $1
         WHERE id = ANY($2::uuid[]) AND archival_status = 'archived'`,
        [archiveKey, gameIds]
      );
      if (
        updateResult &&
        typeof updateResult.rowCount === "number" &&
        updateResult.rowCount !== rows.length
      ) {
        await this.revertOffloadedRows(pool, gameIds, archiveKey);
        throw new Error(
          `Archived ${rows.length} games but marked ${updateResult.rowCount} as offloaded`
        );
      }

      return {
        success: true,
        dryRun: false,
        bucket: resolvedBucket,
        archiveKey,
        manifestKey,
        recordCount: rows.length,
        offloaded: rows.length,
        sha256: archive.sha256,
        sizeBytes: archive.sizeBytes,
        cutoffDate: cutoff.toISOString(),
        minTimestamp,
        maxTimestamp,
        hasMore: rows.length === batchSize,
      };
    } catch (error) {
      if (updateAttempted) {
        await this.revertOffloadedRows(pool, gameIds, archiveKey);
      }
      await this.deleteUploadedObjects(resolvedBucket, uploadedKeys.reverse());
      throw error;
    } finally {
      await fs.promises.rm(tempDir, { recursive: true, force: true });
    }
  }

  async getManifestObject(s3, bucket, archiveKey) {
    const primaryKey = manifestKeyFor(archiveKey);
    const fallbackKey = `${archiveKey}.manifest.json`;
    const candidates = primaryKey === fallbackKey ? [primaryKey] : [primaryKey, fallbackKey];
    let lastError;

    for (const key of candidates) {
      try {
        const response = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        const buffer = await readBodyToBuffer(response?.Body);
        const manifest = JSON.parse(buffer.toString("utf8"));
        return { manifest, manifestKey: key };
      } catch (error) {
        lastError = error;
      }
    }

    throw lastError || new Error("Archive manifest could not be downloaded");
  }

  async readArchiveForGame(archivePath, gameCode) {
    let scannedRecords = 0;
    let matchedGame = null;

    const parser = new NdjsonRecordParser((line) => {
      let record;
      try {
        record = JSON.parse(line);
      } catch (error) {
        throw new Error(`Archive contains invalid NDJSON: ${error.message}`);
      }
      const game = extractGameRecord(record);
      scannedRecords += 1;
      if (game.game_code === gameCode) matchedGame = game;
    });

    await pipeline(
      fs.createReadStream(archivePath),
      zlib.createGunzip(),
      parser
    );

    return { scannedRecords, matchedGame };
  }

  async upsertGameRecord(game) {
    const columns = Object.keys(game).filter((column) => /^[a-z_][a-z0-9_]*$/i.test(column));
    if (!columns.includes("game_code")) {
      throw new Error("Restored game record is missing game_code");
    }
    if (!columns.length) throw new Error("Restored game record has no columns");

    const pool = this.getPool();
    const existing = await pool.query(
      'SELECT "id" FROM public.games WHERE "game_code" = $1 LIMIT 1',
      [game.game_code]
    );
    const updateColumns = columns.filter(
      (column) => column !== "id" && column !== "game_code" && column !== "created_at"
    );

    if (existing?.rows?.length) {
      if (updateColumns.length) {
        const assignments = updateColumns
          .map((column, index) => `"${column}" = $${index + 1}`)
          .join(", ");
        await pool.query(
          `UPDATE public.games SET ${assignments} WHERE "game_code" = $${
            updateColumns.length + 1
          }`,
          [...updateColumns.map((column) => game[column]), game.game_code]
        );
      }
      return { action: "updated", columns: columns.length };
    }

    const quotedColumns = columns.map((column) => `"${column}"`).join(", ");
    const placeholders = columns.map((_column, index) => `$${index + 1}`).join(", ");
    const values = columns.map((column) => game[column]);

    await pool.query(
      `INSERT INTO public.games (${quotedColumns}) VALUES (${placeholders})`,
      values
    );

    return { action: "inserted", columns: columns.length };
  }

  async restoreGameFromColdStorage(objectKey, gameCode, options = {}) {
    const { dryRun = false, bucket = null } = options;
    if (typeof gameCode !== "string" || !gameCode.trim()) {
      throw new Error("gameCode is required");
    }
    if (typeof dryRun !== "boolean") throw new Error("dryRun must be a boolean");

    const location = resolveObjectLocation(objectKey, bucket || process.env.ARCHIVE_S3_BUCKET);
    const s3 = this.getS3Client();
    const { manifest, manifestKey } = await this.getManifestObject(s3, location.bucket, location.key);
    const expectedSha256 = validateManifest(manifest);

    const archiveResponse = await s3.send(
      new GetObjectCommand({ Bucket: location.bucket, Key: location.key })
    );
    if (!archiveResponse || archiveResponse.Body == null) {
      throw new Error("Archive object has no body");
    }

    const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "chesster-cold-restore-"));
    const archivePath = path.join(tempDir, "restore.ndjson.gz");

    try {
      const downloaded = await streamBodyToFileAndHash(archiveResponse.Body, archivePath);
      if (downloaded.sha256.toLowerCase() !== expectedSha256) {
        throw new Error("Archive checksum mismatch: downloaded object failed SHA-256 verification");
      }

      const { scannedRecords, matchedGame } = await this.readArchiveForGame(
        archivePath,
        gameCode.trim()
      );
      if (
        manifest.record_count !== undefined &&
        scannedRecords !== Number(manifest.record_count)
      ) {
        throw new Error(
          `Archive record count mismatch: manifest=${manifest.record_count}, archive=${scannedRecords}`
        );
      }
      if (!matchedGame) {
        throw new Error(`Game ${gameCode} was not found in ${location.key}`);
      }

      if (dryRun) {
        return {
          success: true,
          dryRun: true,
          restored: false,
          wouldRestore: true,
          gameCode: matchedGame.game_code,
          bucket: location.bucket,
          objectKey: location.key,
          manifestKey,
          recordCount: scannedRecords,
          sha256: downloaded.sha256,
        };
      }

      const writeResult = await this.upsertGameRecord(matchedGame);
      return {
        success: true,
        dryRun: false,
        restored: true,
        gameCode: matchedGame.game_code,
        bucket: location.bucket,
        objectKey: location.key,
        manifestKey,
        recordCount: scannedRecords,
        sha256: downloaded.sha256,
        columns: writeResult.columns,
        action: writeResult.action,
      };
    } finally {
      await fs.promises.rm(tempDir, { recursive: true, force: true });
    }
  }
}

const service = new ColdStorageService();

module.exports = service;
module.exports.ColdStorageService = ColdStorageService;
module.exports.SCHEMA_VERSION = SCHEMA_VERSION;
module.exports.DEFAULT_BATCH_SIZE = DEFAULT_BATCH_SIZE;
module.exports.DEFAULT_OLDER_THAN_DAYS = DEFAULT_OLDER_THAN_DAYS;
module.exports.buildArchiveObjectKey = buildArchiveObjectKey;
module.exports.manifestKeyFor = manifestKeyFor;
module.exports.resolveObjectLocation = resolveObjectLocation;
