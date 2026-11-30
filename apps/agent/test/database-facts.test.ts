import { expect, test } from "bun:test";
import { Effect } from "effect";
import {
  collectAllFacts,
  collectFacts,
  parseArchiver,
  parseBackupInfo,
  parseDropWarning,
  parseLagSeconds,
} from "@/exec/database-facts";
import { configPathOf, DATABASE_ROOT } from "@/exec/postgres";
import { runQuery } from "@/exec/queries";
import { fakeHost } from "./support/fake-host";

// The backup facts of a managed database, read from what the tools print (spec 005-database-backup-reliability). The fixtures are
// real: captured on the Magalu test VM with pgBackRest 2.60 and Postgres 18, with the endpoint, bucket and path replaced.
const fixture = (name: string) =>
  Bun.file(new URL(`./fixtures/backup/${name}`, import.meta.url)).text();
const INSTANCE = "11111111-2222-4333-8444-555555555555";
const unit = `scalia-db-${INSTANCE}`;

test("the last backup and the last full backup come from the repository's info, by end time @005-database-backup-reliability @FR-007", async () => {
  // The fixture holds a full, a differential made after it, and an incremental made after that.
  expect(parseBackupInfo(await fixture("pgbackrest-info.json"))).toEqual({
    lastBackup: { type: "incr", finishedAt: "2026-11-30T18:52:19Z" },
    lastFullBackupAt: "2026-11-30T18:52:00Z",
  });
});

test("a repository with no backup yet gives none, and the newest backup wins whatever the order listed @005-database-backup-reliability @FR-007", () => {
  const info = (backup: ReadonlyArray<object>) =>
    JSON.stringify([{ name: "main", status: { code: 0, message: "ok" }, backup }]);
  expect(parseBackupInfo(info([]))).toEqual({ lastBackup: null, lastFullBackupAt: null });
  const backup = (type: string, stop: number) => ({
    label: `${type}-${stop}`,
    type,
    timestamp: { start: stop - 10, stop },
  });
  // Listed newest first: the answer still follows the end time.
  expect(parseBackupInfo(info([backup("diff", 1796064733), backup("full", 1796064720)]))).toEqual({
    lastBackup: { type: "diff", finishedAt: "2026-11-30T18:52:13Z" },
    lastFullBackupAt: "2026-11-30T18:52:00Z",
  });
});

test("info that is not pgBackRest's JSON, or names no stanza, is undefined @005-database-backup-reliability @FR-007", () => {
  expect(parseBackupInfo("ERROR: [055]: unable to load info file")).toBeUndefined();
  expect(parseBackupInfo("[]")).toBeUndefined();
  expect(parseBackupInfo('{"backup": []}')).toBeUndefined();
});

test("the archiver row gives the last archived time, and failures only while archiving is failing @005-database-backup-reliability @FR-008", async () => {
  // Healthy: the last failure (18:47:05) is older than the last archived segment (18:52:20), so no failure counts now.
  expect(parseArchiver(await fixture("pg-stat-archiver.txt"))).toEqual({
    lastArchivedAt: "2026-11-30T18:52:20Z",
    failedSinceLastSuccess: 0,
  });
  // A drop reports the segment as archived to Postgres: the row looks healthy, which is why the log is read for it.
  expect(parseArchiver(await fixture("pg-stat-archiver-outage.txt"))).toEqual({
    lastArchivedAt: "2026-11-30T18:52:34Z",
    failedSinceLastSuccess: 0,
  });
  // Failing now: the last failure is newer than the last success.
  expect(
    parseArchiver(
      "11|00000001000000000000000C|2026-11-30T18:52:34Z|7|00000001000000000000000D|2026-11-30T18:59:00Z",
    ),
  ).toEqual({ lastArchivedAt: "2026-11-30T18:52:34Z", failedSinceLastSuccess: 7 });
  // Nothing archived yet, failing already.
  expect(parseArchiver("0|||3|000000010000000000000001|2026-11-30T18:47:05Z")).toEqual({
    lastArchivedAt: null,
    failedSinceLastSuccess: 3,
  });
  expect(parseArchiver("0|||0||")).toEqual({ lastArchivedAt: null, failedSinceLastSuccess: 0 });
  expect(parseArchiver("not a row")).toBeUndefined();
});

test("the lag is the wait of the oldest segment, in whole seconds, and 0 when none waits @005-database-backup-reliability @FR-008", () => {
  expect(parseLagSeconds("0\n")).toBe(0);
  expect(parseLagSeconds("17\n")).toBe(17);
  for (const bad of ["", "abc", "-1", "1.5", "3 seconds"])
    expect(parseLagSeconds(bad)).toBeUndefined();
});

test("the drop warning of the log gives the time of the latest dropped segment, and other lines give none @005-database-backup-reliability @FR-016", async () => {
  expect(parseDropWarning(await fixture("postgres-log-drop.txt"))).toBe(
    "2026-11-30T18:52:34.130521000Z",
  );
  const quiet = [
    "2026-11-30T18:52:00.073750000Z 2026-11-30 18:52:00.073 P00   INFO: archive-push command begin 2.60.0",
    "2026-11-30T18:53:00.000000000Z 2026-11-30 18:53:00.000 UTC [60] LOG:  statement: DROP TABLE dropped_wal_file",
    "2026-11-30T18:54:00.000000000Z 2026-11-30 18:54:00.000 P00   WARN: dropped some other thing",
  ].join("\n");
  expect(parseDropWarning(quiet)).toBeNull();
  expect(parseDropWarning("")).toBeNull();
});

const answers = async (patch: { readonly info?: string; readonly lag?: string } = {}) => {
  const info = patch.info ?? (await fixture("pgbackrest-info.json"));
  const log = await fixture("postgres-log-drop.txt");
  const archiver = await fixture("pg-stat-archiver.txt");
  return (argv: ReadonlyArray<string>) => {
    const text = argv.join(" ");
    if (text.includes("pgbackrest") && text.includes("info")) return { exitCode: 0, output: info };
    if (text.includes("podman logs")) return { exitCode: 0, output: log };
    if (text.includes("pg_stat_archiver")) return { exitCode: 0, output: archiver };
    if (text.includes("pg_ls_archive_statusdir"))
      return { exitCode: 0, output: patch.lag ?? "3\n" };
    return { exitCode: 1, output: `unexpected ${text}` };
  };
};

test("a database's facts are collected from the four reads and shaped as the report @005-database-backup-reliability @FR-008", async () => {
  const fake = fakeHost(await answers());
  const facts = await Effect.runPromise(collectFacts(INSTANCE).pipe(Effect.provide(fake.layer)));
  expect(facts).toEqual({
    databaseId: INSTANCE,
    lastBackup: { type: "incr", finishedAt: "2026-11-30T18:52:19Z" },
    lastFullBackupAt: "2026-11-30T18:52:00Z",
    archive: { lagSeconds: 3, failedSinceLastSuccess: 0, lastArchivedAt: "2026-11-30T18:52:20Z" },
    walDroppedAt: "2026-11-30T18:52:34.130521000Z",
  });
  // Every read goes to this database's own container, by argv, and the log window is bounded.
  expect(fake.calls.every((argv) => argv.includes(unit))).toBe(true);
  const logs = fake.calls.find((argv) => argv.includes("logs")) ?? [];
  expect(logs).toContain("--since");
  expect(logs).toContain("30m");
});

test("a read that fails refuses the database's round with the cause and the fix @005-database-backup-reliability @FR-008", async () => {
  const fake = fakeHost((argv) =>
    argv.join(" ").includes("info")
      ? { exitCode: 1, output: "ERROR: [055]: unable to open info file" }
      : { exitCode: 0, output: "0\n" },
  );
  const exit = await Effect.runPromiseExit(collectFacts(INSTANCE).pipe(Effect.provide(fake.layer)));
  expect(JSON.stringify(exit)).toContain(INSTANCE);
  expect(JSON.stringify(exit)).toContain("unable to open info file");
  expect(JSON.stringify(exit)).toContain("fix");
});

const B = "22222222-3333-4444-8555-666666666666";
const C = "33333333-4444-4555-8666-777777777777";
const withConfig = (...instances: ReadonlyArray<string>) =>
  Object.fromEntries(instances.map((instance) => [configPathOf(instance), "[global]\n"]));

test("every database with backups on the VM is read, and a preview database with none is left out @005-database-backup-reliability @FR-008", async () => {
  // C is a preview database: its directory has no pgbackrest.conf, so it has no repository to read.
  const fake = fakeHost(
    await answers(),
    withConfig(INSTANCE, B),
    {},
    { [DATABASE_ROOT]: [INSTANCE, B, C] },
  );
  const all = await Effect.runPromise(collectAllFacts.pipe(Effect.provide(fake.layer)));
  expect(all.facts.map((facts) => facts.databaseId).sort()).toEqual([INSTANCE, B].sort());
  expect(all.unreadable).toEqual([]);
});

test("a database that cannot be read is reported with its cause and does not stop the others @005-database-backup-reliability @FR-008", async () => {
  const good = await answers();
  const fake = fakeHost(
    (argv) =>
      argv.includes(`scalia-db-${B}`)
        ? { exitCode: 1, output: "ERROR: stanza main is missing" }
        : good(argv),
    withConfig(INSTANCE, B),
    {},
    { [DATABASE_ROOT]: [B, INSTANCE] },
  );
  const all = await Effect.runPromise(collectAllFacts.pipe(Effect.provide(fake.layer)));
  expect(all.facts.map((facts) => facts.databaseId)).toEqual([INSTANCE]);
  expect(all.unreadable).toHaveLength(1);
  expect(all.unreadable[0]?.databaseId).toBe(B);
  expect(all.unreadable[0]?.cause).toContain("stanza main is missing");
});

test("a VM with no database gives no facts, and the exec query answers with the same lists @005-database-backup-reliability @FR-008", async () => {
  const none = fakeHost(await answers());
  expect(await Effect.runPromise(collectAllFacts.pipe(Effect.provide(none.layer)))).toEqual({
    facts: [],
    unreadable: [],
  });
  const fake = fakeHost(await answers(), withConfig(INSTANCE), {}, { [DATABASE_ROOT]: [INSTANCE] });
  const reply = await Effect.runPromise(
    runQuery({ op: "db.backupFacts" }).pipe(Effect.provide(fake.layer)),
  );
  expect(reply).toMatchObject({ ok: true, op: "db.backupFacts", unreadable: [] });
  expect((reply as { facts: ReadonlyArray<{ databaseId: string }> }).facts[0]?.databaseId).toBe(
    INSTANCE,
  );
});
