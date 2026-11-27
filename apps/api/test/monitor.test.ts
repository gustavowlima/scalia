import { expect, test } from "bun:test";
import { evaluateBackup } from "@/databases/monitor";

const now = new Date("2026-01-01T12:00:00Z");
const healthy = {
  lastBackupAt: new Date("2026-01-01T11:58:00Z"),
  walLagSeconds: 30,
  storageReachable: true,
};

test("a healthy database raises no alert with the default 5 minute RPO", () => {
  expect(evaluateBackup(healthy, now)).toEqual([]);
});

test("backups older than the RPO, WAL lag over the RPO and unreachable storage each alert", () => {
  const kinds = (state: Parameters<typeof evaluateBackup>[0]) =>
    evaluateBackup(state, now).map((alert) => alert.kind);
  expect(kinds({ ...healthy, lastBackupAt: new Date("2026-01-01T11:54:59Z") })).toEqual([
    "backup_stale",
  ]);
  expect(kinds({ ...healthy, lastBackupAt: null })).toEqual(["backup_stale"]);
  expect(kinds({ ...healthy, walLagSeconds: 301 })).toEqual(["wal_lag"]);
  expect(kinds({ ...healthy, storageReachable: false })).toEqual(["storage_unreachable"]);
});

test("every alert carries a cause and a fix", () => {
  const alerts = evaluateBackup(
    { lastBackupAt: null, walLagSeconds: 900, storageReachable: false },
    now,
  );
  expect(alerts).toHaveLength(3);
  for (const alert of alerts) {
    expect(alert.cause.length).toBeGreaterThan(0);
    expect(alert.fix.length).toBeGreaterThan(0);
  }
});

test("a custom RPO replaces the default", () => {
  const state = { ...healthy, rpoMinutes: 1 };
  expect(evaluateBackup(state, now).map((alert) => alert.kind)).toEqual(["backup_stale"]);
});
