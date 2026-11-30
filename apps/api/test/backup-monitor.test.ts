import { expect, test } from "bun:test";
import { type BackupState, evaluateBackup } from "@/databases/monitor";

// The alert rules of a managed database's backup (spec 005-database-backup-reliability): they judge the facts the agent reports, with
// the panel's clock. evaluateBackup is pure.
const MINUTE = 60_000;
const NOW = new Date("2026-11-30T12:00:00Z");
const ago = (ms: number, from: Date = NOW) => new Date(from.getTime() - ms);

// A database a day old, with a backup from an hour ago (older than the 5 minute RPO), whose agent reported 20 seconds ago and whose
// WAL is archived on time.
const healthy: BackupState = {
  lastBackupAt: ago(60 * MINUTE),
  walLagSeconds: 3,
  storageReachable: true,
  factsReportedAt: ago(20_000),
  createdAt: ago(24 * 60 * MINUTE),
  walGapFrom: null,
  walGapTo: null,
};
const kinds = (state: BackupState, at: Date = NOW) =>
  evaluateBackup(state, at).map((alert) => alert.kind);

test("a backup older than the RPO raises no alert while the WAL is archived on time @005-database-backup-reliability @FR-011", () => {
  expect(kinds(healthy)).toEqual([]);
  expect(kinds({ ...healthy, lastBackupAt: ago(7 * 24 * 60 * MINUTE) })).toEqual([]);
});

test("a database with no backup recorded raises backup_stale, once per evaluation, until the first one @005-database-backup-reliability @FR-011 @SC-004", () => {
  const noBackup: BackupState = { ...healthy, lastBackupAt: null };
  for (let minute = 0; minute < 10; minute += 1) {
    const at = new Date(NOW.getTime() + minute * MINUTE);
    // The agent keeps reporting, so the only alert is the missing backup.
    expect(kinds({ ...noBackup, factsReportedAt: ago(10_000, at) }, at)).toEqual(["backup_stale"]);
  }
});

test("ten evaluations in a row, a minute apart, raise no backup_stale while the WAL is current and the agent reports @005-database-backup-reliability @SC-004", () => {
  for (let minute = 0; minute < 10; minute += 1) {
    const at = new Date(NOW.getTime() + minute * MINUTE);
    const evaluation = evaluateBackup({ ...healthy, factsReportedAt: ago(10_000, at) }, at);
    expect(evaluation.map((alert) => alert.kind)).toEqual([]);
  }
});

test("a lag over the RPO raises wal_lag with the lag in its cause, and the RPO itself does not @005-database-backup-reliability @FR-012", () => {
  expect(kinds({ ...healthy, walLagSeconds: 300 })).toEqual([]);
  const alerts = evaluateBackup({ ...healthy, walLagSeconds: 360 }, NOW);
  expect(alerts.map((alert) => alert.kind)).toEqual(["wal_lag"]);
  expect(alerts[0]?.cause).toContain("360");
  // A custom RPO replaces the default.
  expect(kinds({ ...healthy, walLagSeconds: 90, rpoMinutes: 1 })).toEqual(["wal_lag"]);
});

test("reports that stopped for more than 3 minutes raise backup_unknown, and the last lag is not trusted @005-database-backup-reliability @FR-013", () => {
  expect(kinds({ ...healthy, factsReportedAt: ago(3 * MINUTE) })).toEqual([]);
  // The lag of the last report, 900 s, is stale: it is not turned into a wal_lag alert.
  expect(kinds({ ...healthy, walLagSeconds: 900, factsReportedAt: ago(3 * MINUTE + 1) })).toEqual([
    "backup_unknown",
  ]);
  // An agent that never reported, on a database past its first minutes.
  expect(kinds({ ...healthy, factsReportedAt: null })).toEqual(["backup_unknown"]);
});

test("with reports stopped, the unknown-state alert comes at the first evaluation after 3 minutes, at most a minute late @005-database-backup-reliability @SC-007", () => {
  const lastReport = NOW;
  const seen: string[][] = [];
  for (let minute = 1; minute <= 5; minute += 1) {
    const at = new Date(lastReport.getTime() + minute * MINUTE);
    seen.push(kinds({ ...healthy, factsReportedAt: lastReport }, at));
  }
  expect(seen).toEqual([[], [], [], ["backup_unknown"], ["backup_unknown"]]);
});

test("a database still waiting for its first backup is left alone for 15 minutes, and judged after @005-database-backup-reliability @FR-014", () => {
  const creating: BackupState = {
    ...healthy,
    lastBackupAt: null,
    walLagSeconds: 900,
    factsReportedAt: null,
    createdAt: ago(10 * MINUTE),
  };
  // No wal_lag and no backup_unknown inside the grace; the plain "no backup recorded" still shows.
  expect(kinds(creating)).toEqual(["backup_stale"]);
  expect(kinds({ ...creating, createdAt: ago(15 * MINUTE + 1) })).toEqual([
    "backup_stale",
    "backup_unknown",
  ]);
});

test("the grace ends with the first backup: a database with one and no reports is judged at once @005-database-backup-reliability @FR-014", () => {
  const youngButBacked: BackupState = {
    ...healthy,
    createdAt: ago(5 * MINUTE),
    factsReportedAt: ago(4 * MINUTE),
  };
  expect(kinds(youngButBacked)).toEqual(["backup_unknown"]);
});

test("an open WAL interval raises wal_dropped with the time PITR is lost from and the fix, and a closed one does not @005-database-backup-reliability @FR-017", () => {
  const open: BackupState = { ...healthy, walGapFrom: ago(30 * MINUTE), walGapTo: null };
  const alerts = evaluateBackup(open, NOW);
  expect(alerts.map((alert) => alert.kind)).toEqual(["wal_dropped"]);
  expect(alerts[0]?.cause).toContain("2026-11-30T11:30:00");
  expect(alerts[0]?.fix.toLowerCase()).toContain("full backup");
  expect(kinds({ ...open, walGapTo: ago(5 * MINUTE) })).toEqual([]);
});

test("the alert clears when the interval closes, at the next evaluation @005-database-backup-reliability @FR-018", () => {
  const open: BackupState = { ...healthy, walGapFrom: ago(30 * MINUTE), walGapTo: null };
  expect(kinds(open)).toEqual(["wal_dropped"]);
  expect(kinds({ ...open, walGapTo: ago(MINUTE) })).toEqual([]);
});

test("unreachable storage still raises storage_unreachable, and every alert carries a cause and a fix @005-database-backup-reliability @FR-012", () => {
  const all = evaluateBackup(
    {
      ...healthy,
      lastBackupAt: null,
      walLagSeconds: 900,
      storageReachable: false,
      walGapFrom: ago(30 * MINUTE),
    },
    NOW,
  );
  expect(all.map((alert) => alert.kind)).toEqual([
    "backup_stale",
    "wal_lag",
    "wal_dropped",
    "storage_unreachable",
  ]);
  for (const alert of all) {
    expect(alert.cause.length).toBeGreaterThan(0);
    expect(alert.fix.length).toBeGreaterThan(0);
  }
});
