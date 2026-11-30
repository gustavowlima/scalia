// Backup health alerts for managed Postgres (T069). evaluateBackup is pure; the scheduled routine gathers the inputs
// through the BackupHealth service and sends the alerts.
import { Context, Effect, Schedule } from "effect";
import type { Job } from "@/jobs/runner";

export const DEFAULT_RPO_MINUTES = 5; // RNF-12: at most 5 minutes of data loss.

// How long the reports of a database may stop before its state is unknown (spec 005-database-backup-reliability, FR-013): three
// reports, a minute apart. And how long a database that has no backup yet is left alone while its first full backup runs (FR-014).
const FACTS_STALE_MINUTES = 3;
const GRACE_MINUTES = 15;

export type BackupState = {
  readonly lastBackupAt: Date | null;
  readonly walLagSeconds: number;
  readonly storageReachable: boolean;
  readonly rpoMinutes?: number;
  // The panel's clock when the agent's last report arrived; null before the first one.
  readonly factsReportedAt: Date | null;
  // When the database was created, for the grace of its first backup.
  readonly createdAt: Date;
  // The interval with no WAL in the repository after a drop: open while walGapTo is null (data-model.md).
  readonly walGapFrom: Date | null;
  readonly walGapTo: Date | null;
};

export type BackupAlert = {
  readonly kind:
    | "backup_stale"
    | "backup_unknown"
    | "wal_lag"
    | "wal_dropped"
    | "storage_unreachable";
  readonly cause: string;
  readonly fix: string;
};

const MINUTE_MS = 60_000;

// The rules of the alerts (FR-011 to FR-014, FR-017, FR-018). The RPO of 5 minutes (RNF-12) measures how much data a loss can cost,
// which is the lag of the WAL archive, so it is the lag that raises wal_lag; the age of the last backup does not (a daily full backup
// is always older than 5 minutes), and a backup missing altogether is the only backup_stale. A lag the agent reported before its
// reports stopped is not trusted: it is not turned into wal_lag.
export const evaluateBackup = (state: BackupState, now: Date): ReadonlyArray<BackupAlert> => {
  const rpoSeconds = (state.rpoMinutes ?? DEFAULT_RPO_MINUTES) * 60;
  const alerts: BackupAlert[] = [];
  if (state.lastBackupAt === null)
    alerts.push({
      kind: "backup_stale",
      cause: "no backup has been recorded for this database",
      fix: "Run the first backup and confirm it completes",
    });

  const inGrace =
    state.lastBackupAt === null &&
    now.getTime() - state.createdAt.getTime() <= GRACE_MINUTES * MINUTE_MS;
  const silentMs =
    state.factsReportedAt === null
      ? Number.POSITIVE_INFINITY
      : now.getTime() - state.factsReportedAt.getTime();
  const unknown = silentMs > FACTS_STALE_MINUTES * MINUTE_MS;
  if (unknown && !inGrace)
    alerts.push({
      kind: "backup_unknown",
      cause:
        state.factsReportedAt === null
          ? "the agent of the database VM has never reported the state of its backups"
          : `the agent has not reported the state of the backups for ${Math.floor(silentMs / MINUTE_MS)} min, so the last known lag is not trusted`,
      fix: "Check that the agent runs on the database VM and that it reaches the panel",
    });
  if (!unknown && !inGrace && state.walLagSeconds > rpoSeconds)
    alerts.push({
      kind: "wal_lag",
      cause: `WAL archive is ${state.walLagSeconds}s behind, the RPO allows ${rpoSeconds}s`,
      fix: "Check the WAL upload to the organization storage and the network path to it",
    });
  if (state.walGapFrom !== null && state.walGapTo === null)
    alerts.push({
      kind: "wal_dropped",
      cause: `WAL was dropped from ${state.walGapFrom.toISOString()} because the storage could not be reached, so a point-in-time restore is not possible past that time`,
      fix: "Restore the storage connection and run a full backup: point-in-time restore is continuous again from that backup",
    });
  if (!state.storageReachable)
    alerts.push({
      kind: "storage_unreachable",
      cause: "backup storage is unreachable",
      fix: "Check the storage endpoint, its credentials and the network route from the database VM",
    });
  return alerts;
};

export type MonitoredDatabase = { readonly id: string; readonly state: BackupState };

// The routine's ports. The caller reads the stores and probes the storage, so storageReachable is its answer.
export type BackupHealthShape = {
  readonly databases: Effect.Effect<ReadonlyArray<MonitoredDatabase>>;
  readonly now: Effect.Effect<Date>;
  readonly alert: (databaseId: string, alert: BackupAlert) => Effect.Effect<void>;
};

export class BackupHealth extends Context.Service<BackupHealth, BackupHealthShape>()(
  "api/databases/BackupHealth",
) {}

// The RPO is 5 minutes, so one evaluation a minute sees a stale backup within one RPO.
export const DEFAULT_MONITOR_SCHEDULE = Schedule.spaced("1 minute");

// ponytail: an alert is sent on every run while its condition holds; dedupe when a notification sink exists.
export const backupAlertJob = (
  schedule: Schedule.Schedule<unknown, unknown> = DEFAULT_MONITOR_SCHEDULE,
): Job<BackupHealth> => ({
  name: "backup-alerts",
  schedule,
  run: Effect.gen(function* () {
    const health = yield* BackupHealth;
    const now = yield* health.now;
    const databases = yield* health.databases;
    yield* Effect.all(
      databases.flatMap((database) =>
        evaluateBackup(database.state, now).map((alert) => health.alert(database.id, alert)),
      ),
      { concurrency: "unbounded", discard: true },
    );
  }),
});
