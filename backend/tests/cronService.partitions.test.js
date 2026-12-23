jest.mock("../config/supabase", () => ({}));
const { CronService } = require("../services/cronService");

describe("CronService monthly move partitions", () => {
  function setup() {
    const archival = {
      ensureUpcomingMovePartitions: jest.fn().mockResolvedValue({ success: true }),
      listExpiredMovePartitions: jest.fn().mockResolvedValue([]),
      detachArchivedPartition: jest.fn(),
    };
    const service = new CronService({ archival });
    for (const method of ["dispatchTournamentReminders", "dispatchWinnerAnnouncements", "decayInactiveRatingDeviation", "cleanupAbandonedLobbies", "refreshTorNodes", "aggregateHourlyMetrics"]) {
      service[method] = jest.fn().mockResolvedValue({ success: true });
    }
    return { service, archival };
  }

  const originalRetention = process.env.MOVES_PARTITION_RETENTION_MONTHS;
  beforeEach(() => { delete process.env.MOVES_PARTITION_RETENTION_MONTHS; });
  afterAll(() => {
    if (originalRetention === undefined) delete process.env.MOVES_PARTITION_RETENTION_MONTHS;
    else process.env.MOVES_PARTITION_RETENTION_MONTHS = originalRetention;
  });

  test("provisions at startup and once per UTC day, including the 1st", async () => {
    const { service, archival } = setup();
    await service.runScheduledTasks(new Date("2026-11-19T12:00:00Z"));
    await service.runScheduledTasks(new Date("2026-11-19T23:59:00Z"));
    expect(archival.ensureUpcomingMovePartitions).toHaveBeenCalledTimes(1);
    await service.runScheduledTasks(new Date("2026-11-30T23:59:00Z"));
    expect(archival.ensureUpcomingMovePartitions).toHaveBeenCalledTimes(2);
    const rollover = new Date("2026-12-01T00:00:00Z");
    await service.runScheduledTasks(rollover);
    await service.runScheduledTasks(new Date("2026-12-01T00:01:00Z"));
    expect(archival.ensureUpcomingMovePartitions).toHaveBeenCalledTimes(3);
    expect(archival.ensureUpcomingMovePartitions).toHaveBeenLastCalledWith(2, rollover);
    expect(archival.listExpiredMovePartitions).not.toHaveBeenCalled();
  });

  test("retries failures on the next tick", async () => {
    const { service, archival } = setup();
    const log = jest.spyOn(console, "error").mockImplementation(() => {});
    archival.ensureUpcomingMovePartitions.mockRejectedValueOnce(new Error("offline"));
    await service.runScheduledTasks(new Date("2026-12-01T00:00:00Z"));
    expect(service.lastPartitionDay).toBeNull();
    await service.runScheduledTasks(new Date("2026-12-01T00:01:00Z"));
    expect(archival.ensureUpcomingMovePartitions).toHaveBeenCalledTimes(2);
    log.mockRestore();
  });

  test("does not overlap partition checks", async () => {
    const { service, archival } = setup();
    let finish;
    archival.ensureUpcomingMovePartitions.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const first = service.ensureMovePartitions(new Date("2026-12-01T00:00:00Z"));
    await service.ensureMovePartitions(new Date("2026-12-01T00:01:00Z"));
    expect(archival.ensureUpcomingMovePartitions).toHaveBeenCalledTimes(1);
    finish({ success: true });
    await first;
    expect(service.partitionCheckPending).toBe(false);
  });

  test("detaches expired partitions only when a retention window is configured", async () => {
    const { service, archival } = setup();
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    process.env.MOVES_PARTITION_RETENTION_MONTHS = "6";
    archival.listExpiredMovePartitions.mockResolvedValue(["2026_01", "2026_02"]);
    archival.detachArchivedPartition
      .mockResolvedValueOnce({ detached: true, partition: "moves_2026_01" })
      .mockResolvedValueOnce({ detached: false, partition: "moves_2026_02", reason: "unarchived_games" });
    const now = new Date("2026-12-01T00:00:00Z");

    await service.ensureMovePartitions(now);

    const options = { retentionMonths: 6, referenceDate: now };
    expect(archival.listExpiredMovePartitions).toHaveBeenCalledWith(options);
    expect(archival.detachArchivedPartition.mock.calls).toEqual([["2026_01", options], ["2026_02", options]]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("unarchived_games"));
    log.mockRestore();
    warn.mockRestore();
  });
});
