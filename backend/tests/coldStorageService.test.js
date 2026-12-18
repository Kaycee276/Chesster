const crypto = require("crypto");
const zlib = require("zlib");

const mockS3 = {
  objects: new Map(),
  calls: [],
  failHead: false,
  failPutKey: null,
  headOverride: null,
};

jest.mock("@aws-sdk/client-s3", () => {
  const { Readable } = require("stream");

  class MockCommand {
    constructor(input) {
      this.input = input;
    }
  }
  class PutObjectCommand extends MockCommand {}
  class HeadObjectCommand extends MockCommand {}
  class GetObjectCommand extends MockCommand {}
  class DeleteObjectCommand extends MockCommand {}

  async function toBuffer(body) {
    if (body == null) return Buffer.alloc(0);
    if (Buffer.isBuffer(body)) return body;
    if (typeof body === "string") return Buffer.from(body);
    const chunks = [];
    for await (const chunk of body) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }

  class S3Client {
    async send(command) {
      mockS3.calls.push(command);

      if (command instanceof PutObjectCommand) {
        if (mockS3.failPutKey === command.input.Key) {
          throw new Error("S3 upload failed");
        }
        const data = await toBuffer(command.input.Body);
        mockS3.objects.set(command.input.Key, data);
        return { ETag: '"mock-etag"' };
      }

      if (command instanceof HeadObjectCommand) {
        if (mockS3.failHead) throw new Error("S3 HeadObject failed");
        if (mockS3.headOverride) return mockS3.headOverride;
        const object = mockS3.objects.get(command.input.Key);
        if (!object) throw new Error("NotFound");
        return { ETag: '"mock-etag"', ContentLength: object.length };
      }

      if (command instanceof GetObjectCommand) {
        const object = mockS3.objects.get(command.input.Key);
        if (!object) throw new Error(`NoSuchKey: ${command.input.Key}`);
        return { Body: Readable.from([object]) };
      }

      if (command instanceof DeleteObjectCommand) {
        mockS3.objects.delete(command.input.Key);
        return {};
      }

      throw new Error("Unsupported S3 command in test");
    }
  }

  return {
    S3Client,
    PutObjectCommand,
    HeadObjectCommand,
    GetObjectCommand,
    DeleteObjectCommand,
  };
});

jest.mock("../config/db", () => ({ getPool: jest.fn() }));

const { S3Client } = require("@aws-sdk/client-s3");
const { ColdStorageService } = require("../services/coldStorageService");
const { ArchivalService } = require("../services/archivalService");
const { parseOptions } = require("../scripts/restoreArchivedGame");

const NOW = new Date("2026-04-20T12:00:00.000Z");

function sampleGames() {
  return [
    {
      id: "11111111-1111-4111-8111-111111111111",
      game_code: "OLDGAM1",
      status: "finished",
      board_state: { board: [] },
      current_turn: "white",
      is_archived: true,
      archival_status: "archived",
      archive_object_key: null,
      archived_at: new Date("2025-09-01T00:00:00.000Z"),
      updated_at: new Date("2025-09-01T00:00:00.000Z"),
      created_at: new Date("2025-08-31T23:00:00.000Z"),
      pgn: "1. e4 e5",
    },
    {
      id: "22222222-2222-4222-8222-222222222222",
      game_code: "OLDGAM2",
      status: "completed",
      board_state: { board: [] },
      current_turn: "black",
      is_archived: true,
      archival_status: "archived",
      archive_object_key: null,
      archived_at: new Date("2025-10-15T00:00:00.000Z"),
      updated_at: new Date("2025-10-15T00:00:00.000Z"),
      created_at: new Date("2025-10-14T23:00:00.000Z"),
      pgn: "1. d4 d5",
    },
  ];
}

function createRepository(initialGames = sampleGames()) {
  const state = {
    games: initialGames.map((game) => ({ ...game })),
    events: [],
    inserts: [],
    updates: [],
    restored: new Map(),
  };

  const pool = {
    query: jest.fn(async (sql, params = []) => {
      if (sql.includes("FROM public.games g") && sql.includes("LIMIT $2")) {
        const cutoff = new Date(params[0]).valueOf();
        const rows = state.games
          .filter(
            (game) =>
              game.is_archived === true &&
              game.archival_status === "archived" &&
              game.archived_at &&
              new Date(game.archived_at).valueOf() < cutoff
          )
          .sort((left, right) => new Date(left.archived_at) - new Date(right.archived_at))
          .slice(0, params[1]);
        return { rows: rows.map((game) => ({ ...game })) };
      }

      if (sql.includes("SET archival_status = 'offloaded'")) {
        state.events.push("db-offloaded");
        let rowCount = 0;
        for (const game of state.games) {
          if (params[1].includes(game.id) && game.archival_status === "archived") {
            game.archival_status = "offloaded";
            game.archive_object_key = params[0];
            rowCount += 1;
          }
        }
        return { rowCount };
      }

      if (sql.includes("SET archival_status = 'archived'")) {
        for (const game of state.games) {
          if (params[0].includes(game.id) && game.archive_object_key === params[1]) {
            game.archival_status = "archived";
            game.archive_object_key = null;
          }
        }
        return { rowCount: params[0].length };
      }

      if (sql.includes('SELECT "id" FROM public.games WHERE "game_code" = $1')) {
        const row = state.restored.get(params[0]);
        return { rows: row ? [{ id: row.id }] : [] };
      }

      if (sql.includes("INSERT INTO public.games")) {
        const match = sql.match(/INSERT INTO public\.games \(([^)]+)\)/);
        const columns = match[1]
          .split(",")
          .map((column) => column.trim().replace(/"/g, ""));
        const row = Object.fromEntries(columns.map((column, index) => [column, params[index]]));
        state.restored.set(row.game_code, row);
        state.inserts.push({ sql, params });
        return { rows: [{ id: row.id, game_code: row.game_code }], rowCount: 1 };
      }

      if (sql.includes("UPDATE public.games SET")) {
        const gameCode = params[params.length - 1];
        const row = state.restored.get(gameCode);
        if (!row) return { rowCount: 0 };
        const assignments = sql.match(/UPDATE public\.games SET (.*) WHERE/)[1].split(", ");
        assignments.forEach((assignment, index) => {
          const column = assignment.match(/"([^"]+)"/)[1];
          row[column] = params[index];
        });
        state.updates.push({ sql, params });
        return { rowCount: 1 };
      }

      throw new Error(`Unexpected SQL in test: ${sql}`);
    }),
  };

  return { db: { getPool: () => pool }, pool, state };
}

function makeService(repository) {
  return new ColdStorageService({
    db: repository.db,
    s3Client: new S3Client({}),
    now: () => NOW,
  });
}

describe("ColdStorageService", () => {
  const originalBucket = process.env.ARCHIVE_S3_BUCKET;

  beforeAll(() => {
    process.env.ARCHIVE_S3_BUCKET = "test-bucket";
  });

  afterAll(() => {
    if (originalBucket === undefined) delete process.env.ARCHIVE_S3_BUCKET;
    else process.env.ARCHIVE_S3_BUCKET = originalBucket;
  });

  beforeEach(() => {
    mockS3.objects.clear();
    mockS3.calls.length = 0;
    mockS3.failHead = false;
    mockS3.failPutKey = null;
    mockS3.headOverride = null;
  });

  test("streams gzipped NDJSON and writes a checksummed manifest before offloading rows", async () => {
    const repository = createRepository();
    const service = makeService(repository);

    const result = await service.exportArchivedGames({ olderThanDays: 180, batchSize: 500 });

    expect(result.success).toBe(true);
    expect(result.recordCount).toBe(2);
    expect(result.offloaded).toBe(2);
    expect(result.archiveKey).toMatch(
      /^archives\/games\/2026\/04\/batch-\d+\.ndjson\.gz$/
    );
    expect(result.manifestKey).toBe(
      result.archiveKey.replace(/\.ndjson\.gz$/, ".manifest.json")
    );

    const archiveBytes = mockS3.objects.get(result.archiveKey);
    expect(archiveBytes).toBeInstanceOf(Buffer);
    const lines = zlib
      .gunzipSync(archiveBytes)
      .toString("utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ schema_version: 1, game_code: "OLDGAM1" });
    expect(lines[1]).toMatchObject({ schema_version: 1, game_code: "OLDGAM2" });

    const digest = crypto.createHash("sha256").update(archiveBytes).digest("hex");
    expect(result.sha256).toBe(digest);

    const manifest = JSON.parse(mockS3.objects.get(result.manifestKey).toString("utf8"));
    expect(manifest).toMatchObject({
      schema_version: 1,
      archive_object_key: result.archiveKey,
      manifest_object_key: result.manifestKey,
      record_count: 2,
      min_timestamp: "2025-09-01T00:00:00.000Z",
      max_timestamp: "2025-10-15T00:00:00.000Z",
      sha256: digest,
      size_bytes: archiveBytes.length,
    });

    expect(
      mockS3.calls.filter((command) => command.constructor.name === "PutObjectCommand")
    ).toHaveLength(2);
    expect(
      mockS3.calls.filter((command) => command.constructor.name === "HeadObjectCommand")
    ).toHaveLength(1);
    expect(repository.state.games.every((game) => game.archival_status === "offloaded")).toBe(true);
    expect(repository.state.games.every((game) => game.archive_object_key === result.archiveKey)).toBe(true);
  });

  test("does not mark rows offloaded when HeadObject verification fails and cleans uploaded objects", async () => {
    const repository = createRepository();
    const service = makeService(repository);
    mockS3.failHead = true;

    await expect(service.exportArchivedGames()).rejects.toThrow(/HeadObject failed/);

    expect(repository.state.games.every((game) => game.archival_status === "archived")).toBe(true);
    expect(repository.state.games.every((game) => game.archive_object_key === null)).toBe(true);
    expect(mockS3.objects.size).toBe(0);
  });

  test("rejects a corrupt archive during restore before writing to PostgreSQL", async () => {
    const repository = createRepository();
    const service = makeService(repository);
    const exported = await service.exportArchivedGames();

    const archiveBytes = Buffer.from(mockS3.objects.get(exported.archiveKey));
    archiveBytes[archiveBytes.length - 1] ^= 0xff;
    mockS3.objects.set(exported.archiveKey, archiveBytes);

    await expect(
      service.restoreGameFromColdStorage(exported.archiveKey, "OLDGAM1")
    ).rejects.toThrow(/checksum mismatch/i);
    expect(repository.state.inserts).toHaveLength(0);
  });

  test("restores a selected game idempotently on the partitioned games table", async () => {
    const repository = createRepository();
    const service = makeService(repository);
    const exported = await service.exportArchivedGames();

    const first = await service.restoreGameFromColdStorage(
      `s3://tests-bucket/${exported.archiveKey}`,
      "OLDGAM2"
    );
    await service.restoreGameFromColdStorage(exported.archiveKey, "OLDGAM2");

    expect(first).toMatchObject({
      success: true,
      restored: true,
      gameCode: "OLDGAM2",
      recordCount: 2,
    });
    expect(repository.state.inserts).toHaveLength(1);
    expect(repository.state.inserts[0].sql).toContain(
      "INSERT INTO public.games"
    );
    expect(repository.state.inserts[0].sql).not.toContain("ON CONFLICT");
    expect(repository.state.inserts[0].params).toContain("OLDGAM2");
    expect(repository.state.updates).toHaveLength(1);
    expect(repository.state.updates[0].sql).toContain("UPDATE public.games SET");
    expect(repository.state.restored.size).toBe(1);
  });

  test("dry-run restore verifies and locates the game without a database write", async () => {
    const repository = createRepository();
    const service = makeService(repository);
    const exported = await service.exportArchivedGames();

    const result = await service.restoreGameFromColdStorage(
      exported.archiveKey,
      "OLDGAM1",
      { dryRun: true }
    );

    expect(result).toMatchObject({
      success: true,
      dryRun: true,
      restored: false,
      wouldRestore: true,
      gameCode: "OLDGAM1",
    });
    expect(repository.state.inserts).toHaveLength(0);
  });

  test("rejects a manifest record count that does not match the archive", async () => {
    const repository = createRepository();
    const service = makeService(repository);
    const exported = await service.exportArchivedGames();
    const manifest = JSON.parse(mockS3.objects.get(exported.manifestKey).toString("utf8"));
    manifest.record_count = 99;
    mockS3.objects.set(exported.manifestKey, Buffer.from(JSON.stringify(manifest)));

    await expect(
      service.restoreGameFromColdStorage(exported.archiveKey, "OLDGAM1")
    ).rejects.toThrow(/record count mismatch/i);
    expect(repository.state.inserts).toHaveLength(0);
  });

  test("ArchivalService exposes the optional cold-storage hook", async () => {
    const coldStorageService = {
      exportArchivedGames: jest.fn().mockResolvedValue({ success: true, recordCount: 1 }),
    };
    const archivalService = new ArchivalService({ coldStorageService });

    await expect(
      archivalService.offloadArchivedGames({ olderThanDays: 180, batchSize: 500 })
    ).resolves.toEqual({ success: true, recordCount: 1 });
    expect(coldStorageService.exportArchivedGames).toHaveBeenCalledWith({
      olderThanDays: 180,
      batchSize: 500,
    });
  });
});

describe("restoreArchivedGame CLI", () => {
  test("parses object key, game code, and dry-run flags", () => {
    expect(
      parseOptions([
        "--object-key",
        "archives/games/2026/04/batch-1.ndjson.gz",
        "--game-code",
        "OLDGAM1",
        "--dry-run",
      ])
    ).toEqual({
      objectKey: "archives/games/2026/04/batch-1.ndjson.gz",
      gameCode: "OLDGAM1",
      dryRun: true,
    });
  });

  test("requires both an object key and game code", () => {
    expect(() => parseOptions(["--object-key", "archives/test.ndjson.gz"])).toThrow(
      /Usage:/
    );
  });
});
