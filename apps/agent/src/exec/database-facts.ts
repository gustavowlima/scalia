// The backup facts of one managed database on this VM (spec 005-database-backup-reliability, FR-007, FR-008, FR-016): the last
// backup from the repository, the archive state from Postgres, and the WAL drop warning from the database's log. The parsers are pure
// and read what the tools print; collectFacts runs the four reads, together, in the database's own container, by argv.
import { type DatabaseBackupFacts, databaseUnitOf } from "@scalia/contracts";
import { Effect, FileSystem, Option, Result, Schema } from "effect";
import { CommandRunner } from "@/exec/command";
import { configPathOf, DATABASE_ROOT, pgbackrestIn } from "@/exec/postgres";
import type { Refusal } from "@/reconcile/types";
import { fail } from "@/reconcile/types";

type FactsRefusal = Refusal<"executor">;

// How far back the log is read for the drop warning. The panel keeps the episode once a report has seen it, so a window of a few
// reports is enough; it is long enough to cover an agent-net restart or a short loss of the link, and short enough to keep each
// round cheap on a database that logs a lot.
const LOG_WINDOW = "30m";

type BackupType = "full" | "diff" | "incr";

const utc = (epochSeconds: number): string =>
  new Date(epochSeconds * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");

// `pgbackrest info --output=json`: one object per stanza, each with its backups. Only what the facts need is decoded.
const BackupInfo = Schema.Array(
  Schema.Struct({
    backup: Schema.Array(
      Schema.Struct({
        type: Schema.Literals(["full", "diff", "incr"]),
        timestamp: Schema.Struct({ stop: Schema.Number }),
      }),
    ),
  }),
);

export type BackupInfoFacts = {
  readonly lastBackup: { readonly type: BackupType; readonly finishedAt: string } | null;
  readonly lastFullBackupAt: string | null;
};

// The newest backup by its end time, and the newest full one, whatever the order they are listed in. Undefined when the output is
// not pgBackRest's JSON or names no stanza.
export const parseBackupInfo = (output: string): BackupInfoFacts | undefined => {
  const info = Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.fromJsonString(BackupInfo))(output),
  );
  const stanza = info?.[0];
  if (stanza === undefined) return undefined;
  const backups = stanza.backup.map((backup) => ({
    type: backup.type,
    stop: backup.timestamp.stop,
  }));
  const newest = (list: ReadonlyArray<{ readonly type: BackupType; readonly stop: number }>) =>
    list.reduce<(typeof list)[number] | undefined>(
      (best, backup) => (best === undefined || backup.stop > best.stop ? backup : best),
      undefined,
    );
  const last = newest(backups);
  const lastFull = newest(backups.filter((backup) => backup.type === "full"));
  return {
    lastBackup: last === undefined ? null : { type: last.type, finishedAt: utc(last.stop) },
    lastFullBackupAt: lastFull === undefined ? null : utc(lastFull.stop),
  };
};

// The row ARCHIVER_QUERY prints, fields joined by "|": archived_count, last_archived_wal, last_archived_time, failed_count,
// last_failed_wal, last_failed_time, with the times in UTC and empty when there is none. Postgres only keeps the total of failures
// since its statistics were reset, so the count is reported only while the last failure is newer than the last archived segment.
export const parseArchiver = (
  row: string,
):
  | { readonly lastArchivedAt: string | null; readonly failedSinceLastSuccess: number }
  | undefined => {
  const fields = row.trim().split("|");
  if (fields.length !== 6) return undefined;
  const [, , archivedAt = "", failedCount = "", , failedAt = ""] = fields;
  const time = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
  if (!/^\d+$/.test(failedCount)) return undefined;
  if ((archivedAt !== "" && !time.test(archivedAt)) || (failedAt !== "" && !time.test(failedAt)))
    return undefined;
  const failing = failedAt !== "" && (archivedAt === "" || failedAt > archivedAt);
  return {
    lastArchivedAt: archivedAt === "" ? null : archivedAt,
    failedSinceLastSuccess: failing ? Number(failedCount) : 0,
  };
};

// What LAG_QUERY prints: whole seconds, 0 when no segment waits.
export const parseLagSeconds = (output: string): number | undefined => {
  const text = output.trim();
  return /^\d+$/.test(text) ? Number(text) : undefined;
};

// pgBackRest's warning when the queue passed archive-push-queue-max, one line per dropped segment, as `podman logs --timestamps`
// prints it. Seen on pgBackRest 2.60 (spec 005 plan D6). The time is the line's own, and the last matching line is the latest.
const DROP_WARNING =
  /^(\S+)\s.*\bWARN: dropped WAL file '[0-9A-F]{24}' because archive queue exceeded /;
export const parseDropWarning = (log: string): string | null => {
  let latest: string | null = null;
  for (const line of log.split("\n")) latest = DROP_WARNING.exec(line)?.[1] ?? latest;
  return latest;
};

// A timestamp column as text in UTC with a trailing Z, or empty when it is null.
const utcColumn = (column: string): string =>
  `coalesce(to_char(${column} at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), '')`;
const ARCHIVER_QUERY = `select archived_count, coalesce(last_archived_wal, ''), ${utcColumn("last_archived_time")}, failed_count, coalesce(last_failed_wal, ''), ${utcColumn("last_failed_time")} from pg_stat_archiver`;
// pg_ls_archive_statusdir() returns (name, size, modification): the column is `modification`. Found by the integration test on a real
// Postgres, since the unit tests only see the text the query is answered with.
const LAG_QUERY =
  "select coalesce(extract(epoch from now() - min(modification))::int, 0) from pg_ls_archive_statusdir() where name like '%.ready'";

export const collectFacts = (
  instance: string,
): Effect.Effect<DatabaseBackupFacts, FactsRefusal, CommandRunner> =>
  Effect.gen(function* () {
    const runner = yield* CommandRunner;
    const unit = databaseUnitOf(instance);
    const read = (what: string, argv: ReadonlyArray<string>) =>
      runner
        .run(argv)
        .pipe(
          Effect.flatMap((reply) =>
            reply.exitCode === 0
              ? Effect.succeed(reply.output)
              : Effect.fail(
                  fail(
                    "executor",
                    `reading ${what} of database ${instance} failed: ${reply.output.slice(-500)}`,
                    `check that ${unit}.service is running and its pgBackRest config is in place, then try again`,
                  ).error,
                ),
          ),
        );
    const psql = (query: string) => [
      "podman",
      "exec",
      unit,
      "psql",
      "-U",
      "postgres",
      "-X",
      "-At",
      "-F",
      "|",
      "-c",
      query,
    ];
    // Four independent reads: they run together.
    const [info, archiver, lag, log] = yield* Effect.all(
      [
        read("the backups", pgbackrestIn(instance, ["info", "--output=json"])),
        read("the archiver state", psql(ARCHIVER_QUERY)),
        read("the archive lag", psql(LAG_QUERY)),
        read("the log", ["podman", "logs", "--since", LOG_WINDOW, "--timestamps", unit]),
      ],
      { concurrency: "unbounded" },
    );
    const backups = parseBackupInfo(info);
    const archive = parseArchiver(archiver);
    const lagSeconds = parseLagSeconds(lag);
    if (backups === undefined || archive === undefined || lagSeconds === undefined)
      return yield* Effect.fail(
        fail(
          "executor",
          `what the tools printed for database ${instance} is not what the backup facts need`,
          "check the pgBackRest and Postgres versions in the database image, then try again",
        ).error,
      );
    return {
      databaseId: instance,
      lastBackup: backups.lastBackup,
      lastFullBackupAt: backups.lastFullBackupAt,
      archive: {
        lagSeconds,
        failedSinceLastSuccess: archive.failedSinceLastSuccess,
        lastArchivedAt: archive.lastArchivedAt,
      },
      walDroppedAt: parseDropWarning(log),
    };
  });

// The facts of every database with backups on this VM: the directories under DATABASE_ROOT that hold a pgbackrest.conf (a preview
// database has none, and no repository to read). Each database is read on its own, so one that cannot be read, a stopped unit or a
// stanza not created yet, is named in `unreadable` with its cause and the others still go (FR-008). At most 100 go in one report;
// the contract's own limit, which a VM with that many databases would meet long after this is reworked.
export const collectAllFacts: Effect.Effect<
  {
    readonly facts: ReadonlyArray<DatabaseBackupFacts>;
    readonly unreadable: ReadonlyArray<{ readonly databaseId: string; readonly cause: string }>;
  },
  never,
  CommandRunner | FileSystem.FileSystem
> = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const entries = yield* fs
    .readDirectory(DATABASE_ROOT)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  const withBackups: Array<string> = [];
  for (const instance of entries)
    if (yield* fs.exists(configPathOf(instance)).pipe(Effect.orElseSucceed(() => false)))
      withBackups.push(instance);
  const results = yield* Effect.forEach(
    withBackups,
    (instance) => Effect.result(collectFacts(instance)),
    { concurrency: 4 },
  );
  const facts: Array<DatabaseBackupFacts> = [];
  const unreadable: Array<{ databaseId: string; cause: string }> = [];
  results.forEach((result, index) => {
    const databaseId = withBackups[index] ?? "";
    if (Result.isSuccess(result)) facts.push(result.success);
    else
      unreadable.push({ databaseId, cause: `${result.failure.cause} Fix: ${result.failure.fix}` });
  });
  return { facts: facts.slice(0, 100), unreadable };
});
