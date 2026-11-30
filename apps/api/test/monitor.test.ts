import { expect, test } from "bun:test";
import { evaluateBackup } from "@/databases/monitor";

const now = new Date("2026-01-01T12:00:00Z");
const healthy = {
  lastBackupAt: new Date("2026-01-01T11:58:00Z"),
  walLagSeconds: 30,
  storageReachable: true,
  // Spec 005-database-backup-reliability: the agent reported seconds ago, on a database that is old and has no WAL interval open.
  factsReportedAt: new Date("2026-01-01T11:59:50Z"),
  createdAt: new Date("2025-12-01T00:00:00Z"),
  walGapFrom: null,
  walGapTo: null,
};

test("a healthy database raises no alert with the default 5 minute RPO", () => {
  expect(evaluateBackup(healthy, now)).toEqual([]);
});

// Spec 005-database-backup-reliability, FR-011 (approved): the RPO is the WAL lag, so a backup older than 5 minutes no longer alerts on its
// age (a daily full backup always is); only a database with no backup at all is stale. The first expectation changed for that reason.
test("a missing backup, WAL lag over the RPO and unreachable storage each alert, and an old backup alone does not", () => {
  const kinds = (state: Parameters<typeof evaluateBackup>[0]) =>
    evaluateBackup(state, now).map((alert) => alert.kind);
  expect(kinds({ ...healthy, lastBackupAt: new Date("2026-01-01T11:54:59Z") })).toEqual([]);
  expect(kinds({ ...healthy, lastBackupAt: null })).toEqual(["backup_stale"]);
  expect(kinds({ ...healthy, walLagSeconds: 301 })).toEqual(["wal_lag"]);
  expect(kinds({ ...healthy, storageReachable: false })).toEqual(["storage_unreachable"]);
});

test("every alert carries a cause and a fix", () => {
  const alerts = evaluateBackup(
    { ...healthy, lastBackupAt: null, walLagSeconds: 900, storageReachable: false },
    now,
  );
  expect(alerts).toHaveLength(3);
  for (const alert of alerts) {
    expect(alert.cause.length).toBeGreaterThan(0);
    expect(alert.fix.length).toBeGreaterThan(0);
  }
});

// The RPO is the WAL lag (FR-011): with a 1 minute RPO, a 90 second lag alerts and the 30 second one of `healthy` does not.
test("a custom RPO replaces the default", () => {
  const state = { ...healthy, rpoMinutes: 1 };
  expect(evaluateBackup(state, now).map((alert) => alert.kind)).toEqual([]);
  expect(evaluateBackup({ ...state, walLagSeconds: 90 }, now).map((alert) => alert.kind)).toEqual([
    "wal_lag",
  ]);
});
