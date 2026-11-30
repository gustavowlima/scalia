import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Effect, Schedule } from "effect";
import { asResult, onHost, runCommand, runOperation } from "../../apps/agent/src/exec/agent-exec";
import { refreshDatabaseConfigs } from "../../apps/agent/src/exec/database";
import {
  configPathOf,
  DATABASE_ROOT,
  parsePgbackrestRepo,
  pgbackrestIn,
  renderPgbackrestConfig,
} from "../../apps/agent/src/exec/postgres";
import { runQuery } from "../../apps/agent/src/exec/queries";
import type { AgentOperation } from "../../packages/contracts/src/agent-operations";

// Spec 005-database-backup-reliability, against the real tools: the Scalia Postgres image, pgBackRest 2.60 and a local S3 store, driven
// by agent-exec's own operations and queries. It runs only in a Linux host with rootful Podman and that store, as root:
//   SCALIA_CI_PODMAN=1 SCALIA_VM_TESTS=1, the settings of apps/agent/test/vm-database.test.ts (SCALIA_DB_TEST_IMAGE, _S3, _KEY, _SECRET,
//   _BUCKET, _REGION), and SCALIA_CI_S3_CONTAINER, the name of the store's container, which the outage scenarios stop and start.
// The CI job `pgbackrest-integration` sets them; so does the Magalu test VM when the same steps are run by hand.
const enabled = process.env.SCALIA_CI_PODMAN === "1";
const S3_CONTAINER = process.env.SCALIA_CI_S3_CONTAINER ?? "scalia-ci-s3";
const [endpoint = "", port = "443"] = (process.env.SCALIA_DB_TEST_S3 ?? "").split(":");
const bucket = process.env.SCALIA_DB_TEST_BUCKET ?? "scalia-backups";
const region = process.env.SCALIA_DB_TEST_REGION ?? "us-east-1";
const TIMEOUT_MS = Number(process.env.SCALIA_VM_TEST_TIMEOUT_MS ?? 1_200_000);
const SEGMENT_MIB = 16;

const run = (args: ReadonlyArray<string>) => onHost(runCommand([...args]));
const operate = async (op: AgentOperation) => {
  const outcome = await onHost(asResult(runOperation(op)));
  if (!outcome.ok) throw new Error(`${op.op} refused: ${outcome.error.cause}`);
};
const waitFor = async <A>(
  what: string,
  read: () => Promise<A | undefined>,
  seconds: number,
): Promise<A> => {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== undefined) return value;
    await Bun.sleep(2000);
  }
  throw new Error(`gave up waiting for ${what} after ${seconds} s`);
};

type Database = { readonly instance: string; readonly unit: string; readonly cipher: string };
const created: Database[] = [];
let nextIp = 21;

// A managed database, as the panel's db.create makes it: the secrets delivered for its unit, then the operation.
const createDatabase = async (): Promise<Database> => {
  const instance = crypto.randomUUID();
  const unit = `scalia-db-${instance}`;
  const cipher = crypto.randomUUID();
  const dir = `/run/scalia/secrets/${unit}`;
  mkdirSync(dir, { recursive: true });
  for (const [name, value] of Object.entries({
    POSTGRES_PASSWORD: crypto.randomUUID(),
    PGBACKREST_REPO1_S3_KEY: process.env.SCALIA_DB_TEST_KEY ?? "",
    PGBACKREST_REPO1_S3_KEY_SECRET: process.env.SCALIA_DB_TEST_SECRET ?? "",
    PGBACKREST_REPO1_CIPHER_PASS: cipher,
  }))
    writeFileSync(`${dir}/${name}`, value, { mode: 0o400 });
  const database = { instance, unit, cipher };
  created.push(database);
  await operate({
    op: "db.create",
    instance,
    image: process.env.SCALIA_DB_TEST_IMAGE ?? "",
    network: "scalia-pgtest",
    ip: `10.89.50.${nextIp++}`,
    memoryMb: 1024,
    pidsLimit: 256,
    repo: {
      endpoint,
      port: Number(port),
      bucket,
      region,
      uriStyle: "path",
      path: `/ci/${instance}`,
    },
  });
  return database;
};

// The outage scenarios stop the store. Whatever happens in one, the next test and the next run start with it running. The hooks get their
// own time: bun's default of 5 seconds is shorter than stopping a few databases, each of which waits for Postgres to shut down.
afterEach(async () => {
  if (enabled) await run(["podman", "start", S3_CONTAINER]);
}, 60_000);

afterAll(async () => {
  if (!enabled) return;
  for (const { instance, unit } of created)
    for (const args of [
      ["podman", "rm", "-f", "-t", "0", `scalia-restore-${instance}`],
      ["systemctl", "stop", `${unit}.service`],
      ["rm", "-f", `/etc/containers/systemd/${unit}.container`],
      ["systemctl", "daemon-reload"],
      ["podman", "volume", "rm", "-f", unit],
      ["rm", "-rf", `/run/scalia/secrets/${unit}`, `${DATABASE_ROOT}/${instance}`],
    ])
      await run(args);
  await run(["podman", "start", S3_CONTAINER]);
}, 600_000);

const sql = async (unit: string, query: string): Promise<string> => {
  const result = await run(["podman", "exec", unit, "psql", "-U", "postgres", "-X", "-Atc", query]);
  if (result.exitCode !== 0) throw new Error(`query failed: ${result.output}`);
  return result.output.trim();
};
const pgbackrest = (database: Database, args: ReadonlyArray<string>) =>
  run(pgbackrestIn(database.instance, args));
// A command that must succeed: when it does not, the failure carries what the tool printed, never just an exit code.
const mustPass = async (what: string, result: Promise<{ exitCode: number; output: string }>) => {
  const done = await result;
  if (done.exitCode !== 0)
    throw new Error(`${what} exited ${done.exitCode}: ${done.output.slice(-700)}`);
  return done;
};
const configOf = (database: Database) => readFileSync(configPathOf(database.instance), "utf8");
const cpus = () => (readFileSync("/proc/cpuinfo", "utf8").match(/^processor\s*:/gm) ?? []).length;
const facts = async (database: Database) => {
  const reply = await onHost(runQuery({ op: "db.backupFacts" }));
  if (reply.op !== "db.backupFacts") throw new Error("the query answered something else");
  const unreadable = reply.unreadable.find((entry) => entry.databaseId === database.instance);
  if (unreadable !== undefined)
    throw new Error(`the facts of ${database.instance} could not be read: ${unreadable.cause}`);
  return reply.facts.find((entry) => entry.databaseId === database.instance);
};
const filesInData = async (database: Database) =>
  Number(
    (
      await run([
        "podman",
        "exec",
        database.unit,
        "sh",
        "-c",
        "find /var/lib/postgresql/18/docker -type f | wc -l",
      ])
    ).output.trim(),
  );
const repoObjects = async (database: Database) =>
  (await pgbackrest(database, ["repo-ls", "--recurse", "backup/main"])).output
    .split("\n")
    .filter((line) => line.trim() !== "").length;

test.skipIf(!enabled)(
  "a full backup puts far fewer objects in the repository than the database has files @005-database-backup-reliability @FR-001 @SC-001",
  async () => {
    const database = await createDatabase();
    const files = await filesInData(database);
    const objects = await repoObjects(database);
    // Without bundling every file of the data directory was one object; with it, a handful hold them all.
    expect(files).toBeGreaterThan(500);
    expect(objects).toBeLessThan(files / 5);
    expect(configOf(database)).toContain("repo1-bundle=y");
    expect(configOf(database)).not.toContain("repo1-block");
  },
  TIMEOUT_MS,
);

test.skipIf(!enabled)(
  "the real backup and restore commands run with the process counts the config sets, for this host's vCPUs @005-database-backup-reliability @FR-003",
  async () => {
    const database = await createDatabase();
    const total = cpus();
    const backup = Math.max(1, Math.floor(total / 2));
    await sql(database.unit, "create table t as select generate_series(1, 1000) n");
    const backed = await pgbackrest(database, ["--type=incr", "backup"]);
    expect(backed.exitCode).toBe(0);
    // pgBackRest prints every option the config sets, the default value too: --process-max=1 on a host of one or two vCPUs.
    expect(backed.output).toContain(`--process-max=${backup}`);
    await run(["podman", "exec", database.unit, "rm", "-rf", "/tmp/restore-check"]);
    await run([
      "podman",
      "exec",
      database.unit,
      "install",
      "-d",
      "-o",
      "postgres",
      "-g",
      "postgres",
      "-m",
      "700",
      "/tmp/restore-check",
    ]);
    // Through the wrapper like every pgBackRest call of the agent: it exports the keys and the cipher pass from the secrets.
    const restored = await pgbackrest(database, ["--pg1-path=/tmp/restore-check", "restore"]);
    expect(restored.exitCode).toBe(0);
    expect(restored.output).toContain(`--process-max=${total}`);
  },
  TIMEOUT_MS,
);

// The config the renderer wrote before this change, for this database's repository: the frozen fixture with its values replaced.
const oldConfigOf = (database: Database): string => {
  const before = readFileSync(
    new URL("../../apps/agent/test/fixtures/backup/pgbackrest-before.conf", import.meta.url),
    "utf8",
  );
  return before
    .replace("repo1-s3-bucket=acme-backups", `repo1-s3-bucket=${bucket}`)
    .replace("repo1-s3-endpoint=s3.example.com", `repo1-s3-endpoint=${endpoint}`)
    .replace("repo1-storage-port=443", `repo1-storage-port=${port}`)
    .replace("repo1-s3-region=us-east-1", `repo1-s3-region=${region}`)
    .replace("repo1-path=/acme/shop/prod/db-1", `repo1-path=/ci/${database.instance}`);
};

test.skipIf(!enabled)(
  "a database with the old config adopts the new one without being recreated, and its old and new backups both restore and verify @005-database-backup-reliability @FR-005 @FR-006 @SC-002",
  async () => {
    const database = await createDatabase();
    const container = (
      await run(["podman", "inspect", "--format", "{{.Id}}", database.unit])
    ).output.trim();
    // The database as it was before the change: the old config, and a full backup made with it (no bundles).
    writeFileSync(configPathOf(database.instance), oldConfigOf(database), { mode: 0o644 });
    await sql(database.unit, "create table old_rows as select generate_series(1, 5000) n");
    await mustPass(
      "the full backup with the old config",
      pgbackrest(database, ["--type=full", "backup"]),
    );
    const unbundled = await repoObjects(database);

    // The start-up pass of agent-exec brings the config forward and touches nothing else.
    await onHost(refreshDatabaseConfigs);
    expect(configOf(database)).toContain("repo1-bundle=y");
    expect(parsePgbackrestRepo(configOf(database))?.path).toBe(`/ci/${database.instance}`);
    expect(
      (await run(["podman", "inspect", "--format", "{{.Id}}", database.unit])).output.trim(),
    ).toBe(container);
    expect(configOf(database)).toBe(
      renderPgbackrestConfig(
        parsePgbackrestRepo(configOf(database)) as NonNullable<
          ReturnType<typeof parsePgbackrestRepo>
        >,
        cpus(),
        Number(/archive-push-queue-max=(\d+)MiB/.exec(configOf(database))?.[1]),
      ),
    );

    // A new backup on top of the old ones, with bundling on.
    await sql(database.unit, "create table new_rows as select generate_series(1, 5000) n");
    await mustPass(
      "the incremental backup with the new config",
      pgbackrest(database, ["--type=incr", "backup"]),
    );
    expect(await repoObjects(database)).toBeGreaterThan(unbundled);

    // Both restore, and the repository verifies.
    const info = JSON.parse((await pgbackrest(database, ["info", "--output=json"])).output);
    const labels: string[] = info[0].backup.map((entry: { label: string }) => entry.label);
    expect(labels.length).toBeGreaterThanOrEqual(2);
    for (const [index, label] of labels.entries()) {
      const target = `/tmp/restore-${index}`;
      await run(["podman", "exec", database.unit, "rm", "-rf", target]);
      await run([
        "podman",
        "exec",
        database.unit,
        "install",
        "-d",
        "-o",
        "postgres",
        "-g",
        "postgres",
        "-m",
        "700",
        target,
      ]);
      await mustPass(
        `the restore of ${label}`,
        pgbackrest(database, [`--pg1-path=${target}`, `--set=${label}`, "restore"]),
      );
    }
    await mustPass("verify", pgbackrest(database, ["verify"]));
  },
  TIMEOUT_MS,
);

const readyCount = async (database: Database) =>
  Number(
    await sql(
      database.unit,
      "select count(*) from pg_ls_archive_statusdir() where name like '%.ready'",
    ),
  );
// Forces `segments` WAL segments out, each with a write so there is something to switch.
const forceWal = async (database: Database, segments: number) => {
  await sql(database.unit, "create table if not exists burst(n int)");
  for (let i = 0; i < segments; i += 1)
    await sql(database.unit, `insert into burst values (${i}); select pg_switch_wal()`);
};
// The cap lowered in the config this database was created with, the way the plan's scenarios do: 32 MiB, a batch of one segment.
const lowerCap = (database: Database) => {
  const lowered = configOf(database)
    .replace(/archive-push-queue-max=\d+MiB/, "archive-push-queue-max=32MiB")
    .replace(/archive-push-batch-size=\d+MiB/, `archive-push-batch-size=${SEGMENT_MIB}MiB`);
  writeFileSync(configPathOf(database.instance), lowered, { mode: 0o644 });
};

test.skipIf(!enabled)(
  "below the cap an outage drops nothing, and when the store returns the WAL arrives and the lag goes back to zero @005-database-backup-reliability @FR-019 @FR-008",
  async () => {
    const database = await createDatabase();
    lowerCap(database);
    const healthy = await facts(database);
    expect(healthy?.archive.lagSeconds).toBe(0);
    expect(healthy?.walDroppedAt).toBeNull();
    expect(healthy?.lastBackup?.type).toBe("full");

    await run(["podman", "stop", "-t", "2", S3_CONTAINER]);
    // One segment of 16 MiB is below the 32 MiB cap: it waits, and nothing is dropped.
    await forceWal(database, 1);
    // The lag shows at once; the failures show later: with asynchronous archiving Postgres' archive command waits up to a minute for the
    // background push before it reports a failure. Both are what the facts must carry (FR-008).
    const waiting = await waitFor(
      "the lag and the failures to show",
      async () => {
        const now = await facts(database);
        return now !== undefined &&
          now.archive.lagSeconds > 0 &&
          now.archive.failedSinceLastSuccess > 0
          ? now
          : undefined;
      },
      240,
    );
    expect(waiting.archive.failedSinceLastSuccess).toBeGreaterThan(0);
    expect(waiting.walDroppedAt).toBeNull();
    expect(await sql(database.unit, "insert into burst values (99) returning 1")).toContain("1");

    await run(["podman", "start", S3_CONTAINER]);
    const caughtUp = await waitFor(
      "the lag to return to zero",
      async () => {
        const now = await facts(database);
        return now !== undefined &&
          now.archive.lagSeconds === 0 &&
          now.archive.failedSinceLastSuccess === 0
          ? now
          : undefined;
      },
      300,
    );
    expect(caughtUp.walDroppedAt).toBeNull();
    // The archive has every segment, in order, with no gap: pgBackRest checks it.
    expect((await pgbackrest(database, ["check"])).exitCode).toBe(0);
  },
  TIMEOUT_MS,
);

test.skipIf(!enabled)(
  "above the cap an outage keeps the database writable, bounds the queue and shows the drop, and a full backup afterwards restores point-in-time recovery @005-database-backup-reliability @FR-016 @FR-018 @SC-005 @SC-006",
  async () => {
    const database = await createDatabase();
    // The cap of 32 MiB, two segments, is only there to make the drop quick. pgBackRest counts the queue in whole 16 MiB segments, so with it
    // a backup that has three segments ready at once drops its own: the cap goes back to what the agent wrote once the outage is over.
    const production = configOf(database);
    lowerCap(database);
    await run(["podman", "stop", "-t", "2", S3_CONTAINER]);
    // 64 MiB of WAL against a 32 MiB cap, written while the store is down.
    await forceWal(database, 4);
    // The drop is not at once: with asynchronous archiving each call of Postgres' archive command waits up to a minute for the background
    // push before it fails, and the queue is judged on the next call. Two to four minutes is normal.
    const dropped = await waitFor(
      "the drop to show in the facts",
      async () => {
        const now = await facts(database);
        return now?.walDroppedAt != null ? now : undefined;
      },
      480,
    );
    expect(dropped.walDroppedAt).not.toBeNull();
    // The database kept serving writes the whole time, and the queue stayed within the cap plus one batch.
    expect(await sql(database.unit, "insert into burst values (100) returning 1")).toContain("1");
    expect(await readyCount(database)).toBeLessThanOrEqual((32 + SEGMENT_MIB) / SEGMENT_MIB + 1);

    await run(["podman", "start", S3_CONTAINER]);
    writeFileSync(configPathOf(database.instance), production, { mode: 0o644 });
    await waitFor(
      "the archiver to work again",
      async () => ((await pgbackrest(database, ["check"])).exitCode === 0 ? true : undefined),
      240,
    );
    const droppedAt = new Date(dropped.walDroppedAt as string).getTime();
    // A full backup after the drop: its end is after the drop, which is what closes the interval on the panel.
    await mustPass(
      "the full backup after the drop",
      pgbackrest(database, ["--type=full", "backup"]),
    );
    const after = await waitFor(
      "the new full backup in the facts",
      async () => {
        const now = await facts(database);
        return now?.lastFullBackupAt != null && new Date(now.lastFullBackupAt).getTime() > droppedAt
          ? now
          : undefined;
      },
      60,
    );
    expect(after.lastBackup?.type).toBe("full");

    // Point-in-time recovery works to a point after that backup: the rows written after it come back.
    await sql(
      database.unit,
      "create table later(n int); insert into later select generate_series(1, 200)",
    );
    await Bun.sleep(2000);
    const point = await sql(
      database.unit,
      `select to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`,
    );
    await Bun.sleep(2000);
    await sql(database.unit, "insert into later select generate_series(201, 300)");
    await pgbackrest(database, ["check"]);
    const restored = crypto.randomUUID();
    await operate({
      op: "pitr.restore",
      instance: restored,
      source: database.instance,
      pointInTime: point,
    });
    await operate({ op: "pitr.start", instance: restored, source: database.instance });
    created.push({ instance: restored, unit: `scalia-db-${restored}`, cipher: database.cipher });
    await onHost(
      runOperation({ op: "pitr.check", instance: restored }).pipe(
        Effect.retry({ times: 59, schedule: Schedule.spaced("1 second") }),
      ),
    );
    expect(await sql(`scalia-restore-${restored}`, "select count(*) from later")).toBe("200");
  },
  TIMEOUT_MS,
);
