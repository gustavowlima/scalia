// Backup health alerts for managed Postgres (T069). Pure: the routine gathers the inputs and sends the alerts.

export const DEFAULT_RPO_MINUTES = 5; // RNF-12: at most 5 minutes of data loss.

export type BackupState = {
  readonly lastBackupAt: Date | null;
  readonly walLagSeconds: number;
  readonly storageReachable: boolean;
  readonly rpoMinutes?: number;
};

export type BackupAlert = {
  readonly kind: "backup_stale" | "wal_lag" | "storage_unreachable";
  readonly cause: string;
  readonly fix: string;
};

export const evaluateBackup = (state: BackupState, now: Date): ReadonlyArray<BackupAlert> => {
  const rpoSeconds = (state.rpoMinutes ?? DEFAULT_RPO_MINUTES) * 60;
  const alerts: BackupAlert[] = [];
  if (state.lastBackupAt === null)
    alerts.push({
      kind: "backup_stale",
      cause: "no backup has been recorded for this database",
      fix: "Run the first backup and confirm it completes",
    });
  else {
    const ageSeconds = (now.getTime() - state.lastBackupAt.getTime()) / 1000;
    if (ageSeconds > rpoSeconds)
      alerts.push({
        kind: "backup_stale",
        cause: `last backup is ${Math.floor(ageSeconds / 60)} min old, the RPO is ${rpoSeconds / 60} min`,
        fix: "Check the backup job logs and run a backup now",
      });
  }
  if (state.walLagSeconds > rpoSeconds)
    alerts.push({
      kind: "wal_lag",
      cause: `WAL archive is ${state.walLagSeconds}s behind, the RPO allows ${rpoSeconds}s`,
      fix: "Check the WAL upload to the organization storage and the network path to it",
    });
  if (!state.storageReachable)
    alerts.push({
      kind: "storage_unreachable",
      cause: "backup storage is unreachable",
      fix: "Check the storage endpoint, its credentials and the network route from the database VM",
    });
  return alerts;
};
