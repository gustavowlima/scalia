import { expect, test } from "bun:test";
import type { DatabaseBackupFacts } from "@scalia/contracts";
import { applyBackupFacts, type StoredFacts } from "@/databases/backup-facts";

// What the panel keeps of a database's backup facts after a report (spec 005-database-backup-reliability, data-model.md). Pure.
const at = (time: string) => new Date(`2026-11-30T${time}Z`);
const NOW = at("12:00:00");
const none: StoredFacts = {
  lastBackupAt: null,
  lastBackupType: null,
  walGapFrom: null,
  walGapTo: null,
};
const report = (patch: Partial<DatabaseBackupFacts> = {}): DatabaseBackupFacts => ({
  databaseId: "01a22c0f-4f85-763c-965c-1bfa884ae29e",
  lastBackup: { type: "full", finishedAt: "2026-11-30T09:00:00Z" },
  lastFullBackupAt: "2026-11-30T09:00:00Z",
  archive: { lagSeconds: 3, failedSinceLastSuccess: 0, lastArchivedAt: "2026-11-30T11:59:50Z" },
  walDroppedAt: null,
  ...patch,
});

test("a report records the last backup and its type, the archive state, and the panel's own clock @005-database-backup-reliability @FR-007", () => {
  const written = applyBackupFacts(none, report(), NOW);
  expect(written.lastBackupAt).toEqual(at("09:00:00"));
  expect(written.lastBackupType).toBe("full");
  expect(written.walLagSeconds).toBe(3);
  expect(written.archiveFailedCount).toBe(0);
  expect(written.lastArchivedAt).toEqual(at("11:59:50"));
  expect(written.factsReportedAt).toEqual(NOW);
});

test("a report with no backup does not erase the stored one, and an older backup never moves it back @005-database-backup-reliability @FR-007", () => {
  const stored: StoredFacts = { ...none, lastBackupAt: at("10:00:00"), lastBackupType: "diff" };
  const noBackup = applyBackupFacts(
    stored,
    report({ lastBackup: null, lastFullBackupAt: null }),
    NOW,
  );
  expect(noBackup.lastBackupAt).toEqual(at("10:00:00"));
  expect(noBackup.lastBackupType).toBe("diff");
  const older = applyBackupFacts(stored, report(), NOW);
  expect(older.lastBackupAt).toEqual(at("10:00:00"));
  expect(older.lastBackupType).toBe("diff");
  const newer = applyBackupFacts(
    stored,
    report({ lastBackup: { type: "incr", finishedAt: "2026-11-30T11:00:00Z" } }),
    NOW,
  );
  expect(newer.lastBackupAt).toEqual(at("11:00:00"));
  expect(newer.lastBackupType).toBe("incr");
});

test("a drop after the last full backup opens the interval with its time, and a repeated warning keeps the earliest @005-database-backup-reliability @FR-017", () => {
  const opened = applyBackupFacts(none, report({ walDroppedAt: "2026-11-30T10:00:00Z" }), NOW);
  expect(opened.walGapFrom).toEqual(at("10:00:00"));
  expect(opened.walGapTo).toBeNull();
  const again = applyBackupFacts(opened, report({ walDroppedAt: "2026-11-30T10:05:00Z" }), NOW);
  expect(again.walGapFrom).toEqual(at("10:00:00"));
  const earlier = applyBackupFacts(opened, report({ walDroppedAt: "2026-11-30T09:59:00Z" }), NOW);
  expect(earlier.walGapFrom).toEqual(at("09:59:00"));
  expect(earlier.walGapTo).toBeNull();
});

test("a warning older than the last full backup is ignored: it is a drop that backup already covers @005-database-backup-reliability @FR-017", () => {
  const ignored = applyBackupFacts(none, report({ walDroppedAt: "2026-11-30T08:59:00Z" }), NOW);
  expect(ignored.walGapFrom).toBeNull();
  expect(ignored.walGapTo).toBeNull();
});

test("a full backup after the drop closes the interval with its end time, and a differential or incremental does not @005-database-backup-reliability @FR-018", () => {
  const open: StoredFacts = { ...none, walGapFrom: at("10:00:00"), walGapTo: null };
  const stillOpen = applyBackupFacts(
    open,
    report({ lastBackup: { type: "incr", finishedAt: "2026-11-30T11:30:00Z" } }),
    NOW,
  );
  expect(stillOpen.walGapFrom).toEqual(at("10:00:00"));
  expect(stillOpen.walGapTo).toBeNull();
  const closed = applyBackupFacts(
    open,
    report({
      lastBackup: { type: "incr", finishedAt: "2026-11-30T11:30:00Z" },
      lastFullBackupAt: "2026-11-30T11:00:00Z",
    }),
    NOW,
  );
  expect(closed.walGapFrom).toEqual(at("10:00:00"));
  expect(closed.walGapTo).toEqual(at("11:00:00"));
});

test("a closed interval is not reopened by an old warning, and a newer drop replaces it @005-database-backup-reliability @FR-018", () => {
  const closed: StoredFacts = { ...none, walGapFrom: at("10:00:00"), walGapTo: at("11:00:00") };
  const oldWarning = applyBackupFacts(
    closed,
    report({ walDroppedAt: "2026-11-30T10:30:00Z", lastFullBackupAt: "2026-11-30T11:00:00Z" }),
    NOW,
  );
  expect(oldWarning.walGapFrom).toEqual(at("10:00:00"));
  expect(oldWarning.walGapTo).toEqual(at("11:00:00"));
  const replaced = applyBackupFacts(
    closed,
    report({ walDroppedAt: "2026-11-30T11:40:00Z", lastFullBackupAt: "2026-11-30T11:00:00Z" }),
    NOW,
  );
  expect(replaced.walGapFrom).toEqual(at("11:40:00"));
  expect(replaced.walGapTo).toBeNull();
});
