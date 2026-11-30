import { expect, test } from "bun:test";
import { Duration, Effect, Fiber, Layer } from "effect";
import { RpcTest } from "effect/rpc";
import { TestClock } from "effect/testing";
import {
  BACKUP_FACTS_INTERVAL,
  collectFactsRound,
  pushRounds,
} from "../../apps/agent/src/net/backup-facts-push";
import { agentBackupFactsHandlers } from "../../apps/api/src/agent/rpc";
import { applyBackupFacts, type StoredFacts } from "../../apps/api/src/databases/backup-facts";
import { BackupFactsRows } from "../../apps/api/src/databases/backup-facts-rows";
import { AgentBackupFactsRpc, type DatabaseBackupFacts } from "../../packages/contracts/src/agent";

// Spec 005-database-backup-reliability, SC-003: after a backup finishes, the panel shows its time within 2 minutes. The agent's loop and
// the panel's handler run together under the test clock, with the facts changing the way a database's do: a full backup ends 30
// seconds in. Only the rows are in memory; the SQL of the same rows has its own test (apps/api/test/backup-facts-db.test.ts).
const DATABASE = "11111111-2222-4333-8444-555555555555";
const FINISHED = "2026-11-30T12:00:30Z";

const factsAt = (backupDone: boolean): DatabaseBackupFacts => ({
  databaseId: DATABASE,
  lastBackup: backupDone ? { type: "full", finishedAt: FINISHED } : null,
  lastFullBackupAt: backupDone ? FINISHED : null,
  archive: { lagSeconds: 0, failedSinceLastSuccess: 0, lastArchivedAt: null },
  walDroppedAt: null,
});

test("a backup that ends is on the panel within 2 minutes, through the agent's loop and the panel's handler @005-database-backup-reliability @SC-003", async () => {
  let backupDone = false;
  let stored: StoredFacts = {
    lastBackupAt: null,
    lastBackupType: null,
    walGapFrom: null,
    walGapTo: null,
  };
  const rows = BackupFactsRows.of({
    record: (_vmId, facts, now) =>
      Effect.sync(() => {
        const { lastBackupAt, lastBackupType, walGapFrom, walGapTo } = applyBackupFacts(
          stored,
          facts,
          now,
        );
        stored = { lastBackupAt, lastBackupType, walGapFrom, walGapTo };
        return true;
      }),
  });
  const link = {
    // Each round reads the facts as they are then, like the real link does with a call to agent-exec: not a value fixed once.
    backupFacts: () => Effect.sync(() => ({ facts: [factsAt(backupDone)], unreadable: [] })),
  };

  // The RPC call is a few fibers: after the test clock moves, a moment of real time lets the ones it woke finish.
  const settle = TestClock.withLive(Effect.sleep("20 millis"));
  const program = Effect.gen(function* () {
    const client = yield* RpcTest.makeClient(AgentBackupFactsRpc);
    const loop = yield* pushRounds({
      round: collectFactsRound(link, () => Effect.void),
      send: (facts) => client["agent.backupFacts"]({ facts: [...facts] }).pipe(Effect.orDie),
      interval: BACKUP_FACTS_INTERVAL,
    }).pipe(Effect.forkChild);

    yield* TestClock.adjust(Duration.seconds(1));
    expect(stored.lastBackupAt).toBeNull();
    yield* TestClock.adjust(Duration.seconds(29));
    // The backup ends 30 seconds in; the next report is at the minute.
    backupDone = true;
    yield* TestClock.adjust(Duration.seconds(29));
    yield* settle;
    expect(stored.lastBackupAt).toBeNull();
    yield* TestClock.adjust(Duration.seconds(2));
    yield* settle;
    expect(stored.lastBackupAt).toEqual(new Date(FINISHED));
    expect(stored.lastBackupType).toBe("full");
    // Well inside the 2 minutes the spec allows.
    expect(Duration.toMillis(BACKUP_FACTS_INTERVAL)).toBeLessThanOrEqual(2 * 60_000);
    yield* Fiber.interrupt(loop);
  }).pipe(Effect.scoped);

  await Effect.runPromise(
    Effect.provide(
      program,
      Layer.mergeAll(
        TestClock.layer(),
        agentBackupFactsHandlers("vm-1").pipe(Layer.provide(Layer.succeed(BackupFactsRows, rows))),
      ),
    ),
  );
});
