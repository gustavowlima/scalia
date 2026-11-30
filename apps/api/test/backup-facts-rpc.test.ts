import { expect, test } from "bun:test";
import { AgentBackupFactsRpc, type DatabaseBackupFacts } from "@scalia/contracts";
import { Effect, Layer } from "effect";
import { RpcTest } from "effect/rpc";
import { agentBackupFactsHandlers } from "@/agent/rpc";
import { BackupFactsRows } from "@/databases/backup-facts-rows";
import { UNEXPECTED_CAUSE } from "@/rpc/defects";

// The panel's side of agent.backupFacts (spec 005-database-backup-reliability): a VM writes the facts of its own databases only.
const MINE = "11111111-2222-4333-8444-555555555555";
const ALSO_MINE = "11111111-2222-4333-8444-666666666666";
const THEIRS = "22222222-3333-4444-8555-666666666666";
const UNKNOWN = "33333333-4444-4555-8666-777777777777";

const facts = (
  databaseId: string,
  patch: Partial<DatabaseBackupFacts> = {},
): DatabaseBackupFacts => ({
  databaseId,
  lastBackup: { type: "full", finishedAt: "2026-11-30T09:00:00Z" },
  lastFullBackupAt: "2026-11-30T09:00:00Z",
  archive: { lagSeconds: 0, failedSinceLastSuccess: 0, lastArchivedAt: "2026-11-30T11:59:50Z" },
  walDroppedAt: null,
  ...patch,
});

// A rows service that knows which VM each database is on, and keeps what it was asked to write.
const asVm = async (
  reports: ReadonlyArray<unknown>,
  rows?: Partial<BackupFactsRows["Service"]>,
) => {
  const owners = new Map([
    [MINE, "vm-1"],
    [ALSO_MINE, "vm-1"],
    [THEIRS, "vm-2"],
  ]);
  const stored: Array<{ vmId: string; databaseId: string; now: Date }> = [];
  const service = BackupFactsRows.of({
    record: (vmId, report, now) =>
      Effect.sync(() => {
        if (owners.get(report.databaseId) !== vmId) return false;
        stored.push({ vmId, databaseId: report.databaseId, now });
        return true;
      }),
    ...rows,
  });
  const exit = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const client = yield* RpcTest.makeClient(AgentBackupFactsRpc);
        // `reports` may hold a report that breaks the contract on purpose; the client's own encoding refuses it before the handler.
        return yield* client["agent.backupFacts"]({
          facts: reports as ReadonlyArray<DatabaseBackupFacts>,
        });
      }),
    ).pipe(
      Effect.provide(
        agentBackupFactsHandlers("vm-1").pipe(
          Layer.provide(Layer.succeed(BackupFactsRows, service)),
        ),
      ),
      Effect.exit,
    ),
  );
  return { exit, stored };
};

test("the reports of the VM's own databases are stored with the VM's id and the panel's clock @005-database-backup-reliability @FR-007", async () => {
  const before = Date.now();
  const { exit, stored } = await asVm([facts(MINE), facts(ALSO_MINE)]);
  expect(exit._tag).toBe("Success");
  expect(stored.map((entry) => [entry.vmId, entry.databaseId])).toEqual([
    ["vm-1", MINE],
    ["vm-1", ALSO_MINE],
  ]);
  for (const entry of stored) {
    expect(entry.now.getTime()).toBeGreaterThanOrEqual(before);
    expect(entry.now.getTime()).toBeLessThanOrEqual(Date.now());
  }
});

test("a report for a database that is not on the VM is refused with the cause and the fix, and nothing is stored for it @005-database-backup-reliability @FR-010", async () => {
  const { exit, stored } = await asVm([facts(MINE), facts(THEIRS), facts(UNKNOWN)]);
  expect(exit._tag).toBe("Failure");
  const text = JSON.stringify(exit);
  expect(text).toContain(THEIRS);
  expect(text).toContain(UNKNOWN);
  expect(text).toContain("vm-1");
  expect(text).toContain("Fix:");
  // The healthy database of the same batch is not lost because another one is refused.
  expect(stored.map((entry) => entry.databaseId)).toEqual([MINE]);
});

test("a report that breaks the contract is refused and nothing is stored @005-database-backup-reliability @FR-009", async () => {
  const bad = {
    ...facts(MINE),
    archive: { lagSeconds: -1, failedSinceLastSuccess: 0, lastArchivedAt: null },
  };
  const { exit, stored } = await asVm([facts(ALSO_MINE), bad]);
  expect(exit._tag).toBe("Failure");
  expect(stored).toEqual([]);
});

test("an empty call stores nothing and is accepted @005-database-backup-reliability @FR-007", async () => {
  const { exit, stored } = await asVm([]);
  expect(exit._tag).toBe("Success");
  expect(stored).toEqual([]);
});

test("a defect while storing reaches the VM as the fixed text, without its raw message @005-database-backup-reliability @FR-010", async () => {
  const { exit } = await asVm([facts(MINE)], {
    record: () => Effect.die(new Error("SELECT * FROM managed_database at db.internal:5432")),
  });
  expect(exit._tag).toBe("Failure");
  const text = JSON.stringify(exit);
  expect(text).not.toContain("db.internal");
  expect(text).toContain(UNEXPECTED_CAUSE);
});
