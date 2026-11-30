// What the panel keeps of a managed database's backup facts after a report from its agent (spec 005-database-backup-reliability,
// data-model.md). Pure: the SQL that reads the stored columns and writes the result is in databases/backup-facts-rows.ts.
import type { DatabaseBackupFacts } from "@scalia/contracts";

// The stored columns the rules read. `walGapFrom` and `walGapTo` are the interval with no WAL in the repository after a drop:
// open while `walGapTo` is null, closed once a full backup has finished after it.
export type StoredFacts = {
  readonly lastBackupAt: Date | null;
  readonly lastBackupType: "full" | "diff" | "incr" | null;
  readonly walGapFrom: Date | null;
  readonly walGapTo: Date | null;
};

export type FactsWrite = StoredFacts & {
  readonly walLagSeconds: number;
  readonly archiveFailedCount: number;
  readonly lastArchivedAt: Date | null;
  // The panel's clock when the report arrived, never the agent's: it decides whether reports stopped (FR-013).
  readonly factsReportedAt: Date;
};

const instant = (utc: string | null): Date | null => (utc === null ? null : new Date(utc));

// The last backup only moves forward: a report with none, or with an older one (a repeated or out-of-order report), keeps the stored.
const lastBackupOf = (stored: StoredFacts, facts: DatabaseBackupFacts) => {
  const reported = facts.lastBackup;
  if (reported === null) return { at: stored.lastBackupAt, type: stored.lastBackupType };
  const finishedAt = new Date(reported.finishedAt);
  if (stored.lastBackupAt !== null && finishedAt <= stored.lastBackupAt)
    return { at: stored.lastBackupAt, type: stored.lastBackupType };
  return { at: finishedAt, type: reported.type };
};

// The interval of WAL a drop left out of the repository (FR-016 to FR-018):
// - a warning older than the last full backup, or than the end of a closed interval, is a drop already covered and is ignored;
// - otherwise it opens an interval, or, when one is open, keeps the earliest time of the episode;
// - a full backup that finished after the start of an open interval closes it with that backup's end. A differential or an
//   incremental does not: they only add to a backup chain that still has the hole in its WAL.
const gapOf = (stored: StoredFacts, facts: DatabaseBackupFacts) => {
  const fullAt = instant(facts.lastFullBackupAt);
  const dropped = instant(facts.walDroppedAt);
  const isOpen = stored.walGapFrom !== null && stored.walGapTo === null;
  const covered =
    dropped !== null &&
    ((fullAt !== null && dropped <= fullAt) ||
      (stored.walGapTo !== null && dropped <= stored.walGapTo));

  let from = stored.walGapFrom;
  let to = stored.walGapTo;
  if (dropped !== null && !covered) {
    from =
      isOpen && stored.walGapFrom !== null && stored.walGapFrom < dropped
        ? stored.walGapFrom
        : dropped;
    to = null;
  }
  if (from !== null && to === null && fullAt !== null && fullAt > from) to = fullAt;
  return { from, to };
};

export const applyBackupFacts = (
  stored: StoredFacts,
  facts: DatabaseBackupFacts,
  now: Date,
): FactsWrite => {
  const backup = lastBackupOf(stored, facts);
  const gap = gapOf(stored, facts);
  return {
    lastBackupAt: backup.at,
    lastBackupType: backup.type,
    walGapFrom: gap.from,
    walGapTo: gap.to,
    walLagSeconds: facts.archive.lagSeconds,
    archiveFailedCount: facts.archive.failedSinceLastSuccess,
    lastArchivedAt: instant(facts.archive.lastArchivedAt),
    factsReportedAt: now,
  };
};
