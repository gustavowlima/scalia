// The db.create operation (T067): one managed Postgres instance on this VM, with its backups set up before it is reported
// created. The steps run in order and stop at the first failure:
//   1. the secrets delivered for the unit (secrets.deliver) are all present; without them nothing is written;
//   2. the pgBackRest config (no secret) and the Quadlet unit are written, and systemd reloads;
//   3. the unit starts, and Postgres answers pg_isready;
//   4. pgBackRest creates the stanza in the repo, a WAL switch wakes the archiver that tried before the stanza existed, and the first full
//      backup is taken (the base every restore starts from).
// A retry after a failure starts again from step 1: each step is safe to repeat (the files are rewritten, start and
// stanza-create are idempotent, and a second full backup only adds one).
import {
  DATABASE_SECRET_NAMES,
  type DbCreateOperation,
  type DbDeleteOperation,
  databaseUnitOf,
  SECRETS_ROOT,
} from "@scalia/contracts";
import { Effect, FileSystem, Option, Schedule } from "effect";
import { CommandRunner } from "@/exec/command";
import { probeCpus } from "@/exec/host-probe";
import {
  configPathOf,
  DATABASE_ROOT,
  parsePgbackrestRepo,
  parseQueueMaxMiB,
  pgbackrestIn,
  renderPgbackrestConfig,
  renderPostgresUnit,
} from "@/exec/postgres";
import { QUADLET_DIR, SUFFIX } from "@/exec/replicas";
import type { SealVault } from "@/exec/seal";
import { forgetSecrets } from "@/exec/secrets";
import { freeBytesOf, queueLimitMiB, VOLUMES_PATH } from "@/exec/wal-queue";
import type { Refusal } from "@/reconcile/types";
import { fail, message } from "@/reconcile/types";

type DatabaseRefusal = Refusal<"executor">;

const refuse = (cause: string, fix: string): DatabaseRefusal => fail("executor", cause, fix).error;

// How long a fresh instance may take to answer: initdb plus the first start. Overridden by the tests.
export const READY_SCHEDULE = Schedule.spaced("2 seconds").pipe(
  Schedule.upTo({ duration: "2 minutes" }),
);

const run = (args: ReadonlyArray<string>, what: string, fix: string) =>
  Effect.gen(function* () {
    const runner = yield* CommandRunner;
    const reply = yield* runner.run(args);
    if (reply.exitCode !== 0)
      return yield* Effect.fail(refuse(`${what} failed: ${reply.output.slice(-1000)}`, fix));
    return reply.output;
  });

// How long stanza-create may keep finding the stanza's archive lock taken (spec 005-database-backup-reliability): the asynchronous
// archive-push holds it while it tries WAL that Postgres produced before the stanza existed, and frees it between two runs.
export const LOCK_SCHEDULE = Schedule.spaced("2 seconds").pipe(
  Schedule.upTo({ duration: "2 minutes" }),
);

export const createDatabase = (
  op: DbCreateOperation,
  ready: Schedule.Schedule<unknown> = READY_SCHEDULE,
  lock: Schedule.Schedule<unknown> = LOCK_SCHEDULE,
): Effect.Effect<void, DatabaseRefusal, CommandRunner | FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const unit = databaseUnitOf(op.instance);
    const io = (what: string) => (error: unknown) =>
      refuse(
        `${what}: ${message(error)}`,
        "check that agent-exec runs as root and its state directory is writable, then send db.create again",
      );

    const repo = op.repo;
    // A preview database with no backups needs only its password.
    const needed = repo === undefined ? (["POSTGRES_PASSWORD"] as const) : DATABASE_SECRET_NAMES;
    const missing: string[] = [];
    for (const name of needed)
      if (
        !(yield* fs
          .exists(`${SECRETS_ROOT}/${unit}/${name}`)
          .pipe(Effect.orElseSucceed(() => false)))
      )
        missing.push(name);
    if (missing.length > 0)
      return yield* Effect.fail(
        refuse(
          `the secrets of ${unit} are not on this VM: ${missing.join(", ")}`,
          `send secrets.deliver for unit ${unit} with ${needed.join(", ")}, then send db.create again`,
        ),
      );

    const unitText = yield* Effect.try({
      try: () => renderPostgresUnit({ ...op, backups: repo !== undefined }),
      catch: (error) => refuse(message(error), "send db.create with valid values"),
    });
    yield* fs
      .makeDirectory(`${DATABASE_ROOT}/${op.instance}`, { recursive: true, mode: 0o755 })
      .pipe(Effect.mapError(io("could not create the instance directory")));
    // Readable by the container's postgres user, which is outside the host's users (UserNS=auto): no secret is in it. The VM's
    // processors size the backup and restore parallelism (spec 005-database-backup-reliability, FR-003).
    if (repo !== undefined) {
      const cpus = yield* probeCpus;
      const queueMaxMiB = queueLimitMiB(yield* freeBytesOf(VOLUMES_PATH));
      yield* fs
        .writeFileString(
          configPathOf(op.instance),
          renderPgbackrestConfig(repo, cpus, queueMaxMiB),
          {
            mode: 0o644,
          },
        )
        .pipe(Effect.mapError(io("could not write the pgBackRest config")));
    }
    yield* fs
      .writeFileString(`${QUADLET_DIR}/${unit}${SUFFIX}`, unitText, { mode: 0o644 })
      .pipe(Effect.mapError(io("could not write the database unit")));
    yield* run(
      ["systemctl", "daemon-reload"],
      "systemctl daemon-reload",
      "check the unit with `/usr/lib/systemd/system-generators/podman-system-generator --dryrun`, then send db.create again",
    );
    yield* run(
      ["systemctl", "start", `${unit}.service`],
      `starting ${unit}`,
      `read journalctl -u ${unit}.service, fix the cause, then send db.create again`,
    );
    yield* run(
      // Over TCP: the entrypoint's temporary init server listens on the socket only (bug database-ready-race).
      ["podman", "exec", unit, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"],
      `waiting for ${unit} to accept connections`,
      `read journalctl -u ${unit}.service; the instance did not answer in time`,
    ).pipe(Effect.retry(ready));
    // No repo: a preview database, ready once it answers.
    if (repo === undefined) return;
    const repoFix =
      "check the storage connection (endpoint, bucket, credential and its prefix), then send db.create again";
    // [050] is pgBackRest's "unable to acquire lock": the archive lock is taken by the background push. stanza-create is idempotent, so it
    // is tried again while that is the answer; any other failure, a refused credential or an unreachable store, ends it at once.
    yield* run(
      pgbackrestIn(op.instance, ["stanza-create"]),
      "pgBackRest stanza-create",
      repoFix,
    ).pipe(Effect.retry({ schedule: lock, while: (refusal) => refusal.cause.includes("[050]") }));
    // Postgres starts archiving WAL as soon as it is up, before the stanza exists: the first segments fail three times and the archiver
    // sleeps for a minute. The first backup waits for the segment before it for exactly that long (pgBackRest's archive-timeout), so it
    // can fail with [082] against a store fast enough to get there first. A WAL record and a switch make a new segment ready, which wakes
    // the archiver at once: it pushes the waiting ones in order, now that the repository exists. Found by the integration test on a
    // real Postgres (spec 005-database-backup-reliability).
    yield* run(
      [
        "podman",
        "exec",
        unit,
        "psql",
        "-U",
        "postgres",
        "-X",
        "-At",
        "-c",
        "checkpoint",
        "-c",
        "select pg_switch_wal()",
      ],
      "waking the WAL archiver",
      repoFix,
    );
    yield* run(
      pgbackrestIn(op.instance, ["--type=full", "backup"]),
      "the first full backup",
      repoFix,
    );
  });

// db.delete (spec database-delete, FR-002, FR-005): the instance leaves this VM. The unit stops, then its Quadlet file, its data
// volume, its pgBackRest directory and its secrets go. Each step is safe to repeat, so a second send after a partial run
// finishes the removal: a unit that is not loaded (systemctl exit 5) and a volume that does not exist count as gone. Nothing
// touches the storage: the backups stay until their retention expires.
const NOT_LOADED = 5;
export const deleteDatabase = (
  op: DbDeleteOperation,
): Effect.Effect<void, DatabaseRefusal, CommandRunner | FileSystem.FileSystem | SealVault> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const runner = yield* CommandRunner;
    const unit = databaseUnitOf(op.instance);
    const again = "fix the cause, then send db.delete again";
    const stopped = yield* runner.run(["systemctl", "stop", `${unit}.service`]);
    if (stopped.exitCode !== 0 && stopped.exitCode !== NOT_LOADED)
      return yield* Effect.fail(
        refuse(`stopping ${unit} failed: ${stopped.output.slice(-1000)}`, again),
      );
    const remove = (path: string, what: string) =>
      fs
        .remove(path, { recursive: true, force: true })
        .pipe(
          Effect.mapError((error) => refuse(`could not remove ${what}: ${message(error)}`, again)),
        );
    yield* remove(`${QUADLET_DIR}/${unit}${SUFFIX}`, "the database unit");
    yield* run(["systemctl", "daemon-reload"], "systemctl daemon-reload", again);
    const volume = yield* runner.run(["podman", "volume", "exists", unit]);
    if (volume.exitCode === 0)
      yield* run(["podman", "volume", "rm", unit], `removing the volume ${unit}`, again);
    yield* remove(`${DATABASE_ROOT}/${op.instance}`, "the instance directory");
    yield* forgetSecrets(unit).pipe(Effect.mapError((refusal) => refuse(refusal.cause, again)));
  });

// At start (spec 005-database-backup-reliability, FR-006): every database on this VM gets the pgBackRest config the current renderer
// writes, so a database created before a change adopts it without being recreated. Only pgbackrest.conf is rewritten: the options are
// in it, not in the unit, so nothing restarts and the volume and the repository are not touched. Each pass is safe to repeat (a config
// that already matches is not written), a preview database has no config and is skipped, and a config that is not one this module
// wrote is logged and left alone. One database's failure never stops the others or the start of agent-exec.
export const refreshDatabaseConfigs: Effect.Effect<
  void,
  never,
  CommandRunner | FileSystem.FileSystem
> = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const cpus = yield* probeCpus;
  const instances = yield* fs
    .readDirectory(DATABASE_ROOT)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  for (const instance of instances) {
    const path = configPathOf(instance);
    const current = yield* fs.readFileString(path).pipe(Effect.option);
    if (Option.isNone(current)) continue;
    const repo = parsePgbackrestRepo(current.value);
    if (repo === undefined) {
      yield* Effect.logWarning(
        `the pgBackRest config of database ${instance} is not one agent-exec wrote, so it was left as it is`,
      );
      continue;
    }
    const queueMaxMiB =
      parseQueueMaxMiB(current.value) ?? queueLimitMiB(yield* freeBytesOf(VOLUMES_PATH));
    const next = renderPgbackrestConfig(repo, cpus, queueMaxMiB);
    if (next === current.value) continue;
    yield* fs.writeFileString(path, next, { mode: 0o644 }).pipe(
      Effect.matchEffect({
        onSuccess: () =>
          Effect.logInfo(`the pgBackRest config of database ${instance} was updated`),
        onFailure: (error) =>
          Effect.logWarning(
            `the pgBackRest config of database ${instance} could not be updated: ${message(error)}`,
          ),
      }),
    );
  }
});
