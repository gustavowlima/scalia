import { expect, test } from "bun:test";
import type { DatabaseBackupFacts } from "@scalia/contracts";
import { Duration, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { BACKUP_FACTS_INTERVAL, collectFactsRound, pushRounds } from "@/net/backup-facts-push";
import { fakeLink } from "./support/fake-link";

// The push of the backup facts to the panel (spec 005-database-backup-reliability, FR-008): agent-net asks agent-exec for the facts of
// every database on the VM and sends them, once per interval.
const A = "11111111-2222-4333-8444-555555555555";
const B = "22222222-3333-4444-8555-666666666666";
const facts = (databaseId: string): DatabaseBackupFacts => ({
  databaseId,
  lastBackup: { type: "full", finishedAt: "2026-11-30T09:00:00Z" },
  lastFullBackupAt: "2026-11-30T09:00:00Z",
  archive: { lagSeconds: 0, failedSinceLastSuccess: 0, lastArchivedAt: "2026-11-30T11:59:50Z" },
  walDroppedAt: null,
});

test("a round gives the facts agent-exec read, and names each database it could not read @005-database-backup-reliability @FR-008", async () => {
  const link = fakeLink({
    backupFacts: {
      facts: [facts(A)],
      unreadable: [{ databaseId: B, cause: "stanza main is missing" }],
    },
  });
  const said: string[] = [];
  const round = await Effect.runPromise(
    collectFactsRound(link.link, (text) => Effect.sync(() => void said.push(text))),
  );
  expect(round).toEqual([facts(A)]);
  expect(said).toHaveLength(1);
  expect(said[0]).toContain(B);
  expect(said[0]).toContain("stanza main is missing");
});

test("a round agent-exec cannot answer is empty, not a failure, and says why @005-database-backup-reliability @FR-008", async () => {
  const said: string[] = [];
  const round = await Effect.runPromise(
    collectFactsRound(fakeLink({}).link, (text) => Effect.sync(() => void said.push(text))),
  );
  expect(round).toEqual([]);
  expect(said).toHaveLength(1);
});

test("the interval is one minute, the longest the spec allows between two reports @005-database-backup-reliability @FR-008", () => {
  expect(Duration.toMillis(BACKUP_FACTS_INTERVAL)).toBe(60_000);
});

test("one report is sent per interval, the first at once, and a round with no facts sends nothing @005-database-backup-reliability @FR-008", async () => {
  const sent: Array<ReadonlyArray<DatabaseBackupFacts>> = [];
  let rounds = 0;
  const program = Effect.gen(function* () {
    const fiber = yield* pushRounds({
      round: Effect.sync(() => {
        rounds += 1;
        return rounds === 3 ? [] : [facts(A)];
      }),
      send: (batch) => Effect.sync(() => void sent.push(batch)),
      interval: BACKUP_FACTS_INTERVAL,
    }).pipe(Effect.forkChild);
    yield* TestClock.adjust("0 millis");
    expect(sent).toHaveLength(1);
    yield* TestClock.adjust("1 minute");
    expect(sent).toHaveLength(2);
    // The third round has no facts: it is run, and nothing is sent.
    yield* TestClock.adjust("1 minute");
    expect(rounds).toBe(3);
    expect(sent).toHaveLength(2);
    yield* TestClock.adjust("1 minute");
    expect(sent).toHaveLength(3);
    yield* Fiber.interrupt(fiber);
  });
  await Effect.runPromise(Effect.provide(program, TestClock.layer()));
});

test("a send that fails ends the session with its error, so the link reconnects @005-database-backup-reliability @FR-008", async () => {
  const exit = await Effect.runPromiseExit(
    pushRounds({
      round: Effect.succeed([facts(A)]),
      send: () => Effect.fail("the panel did not accept the report"),
      interval: BACKUP_FACTS_INTERVAL,
    }),
  );
  expect(JSON.stringify(exit)).toContain("the panel did not accept the report");
});
