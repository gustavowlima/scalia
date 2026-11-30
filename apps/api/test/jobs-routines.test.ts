import { expect, test } from "bun:test";
import { Effect, Layer, Schedule } from "effect";
import { type BackupAlert, BackupHealth, backupAlertJob } from "@/databases/monitor";
import { CertificateRenewal, RenewalFailed, renewalJob } from "@/domains/renew";
import { type Job, runJob } from "@/jobs/runner";

// The job runner and the two routines that use it (T069, T084). Time and ports are injected; no network.

const NOW = new Date("2026-11-27T00:00:00Z");
const DAY_MS = 86_400_000;
const MIN_MS = 60_000;

test("a job runs once for Schedule.recurs(0)", async () => {
  let runs = 0;
  const job: Job = {
    name: "count",
    schedule: Schedule.recurs(0),
    run: Effect.sync(() => {
      runs += 1;
    }),
  };
  await Effect.runPromise(runJob(job));
  expect(runs).toBe(1);
});

test("a failed run is logged and the schedule still runs the job again", async () => {
  let runs = 0;
  const job: Job = {
    name: "flaky",
    // Two repetitions after the first run: three runs in all.
    schedule: Schedule.recurs(2),
    run: Effect.suspend(() => {
      runs += 1;
      return runs === 1 ? Effect.die(new Error("first run breaks")) : Effect.void;
    }),
  };
  await Effect.runPromise(runJob(job));
  expect(runs).toBe(3);
});

// Spec 005-database-backup-reliability (FR-011): a backup is stale only when none was ever recorded, so the stale database here has
// none. Every database has reported a few seconds ago and is old, so only the rules under test apply.
const reported = {
  factsReportedAt: new Date(NOW.getTime() - 10_000),
  createdAt: new Date(0),
  walGapFrom: null,
  walGapTo: null,
};

test("the backup routine alerts on a missing backup, a lagging WAL and an unreachable storage", async () => {
  const alerts: Array<readonly [string, BackupAlert["kind"]]> = [];
  const health = Layer.succeed(BackupHealth, {
    now: Effect.succeed(NOW),
    databases: Effect.succeed([
      {
        id: "db-stale",
        state: {
          lastBackupAt: null,
          walLagSeconds: 0,
          storageReachable: true,
          ...reported,
        },
      },
      {
        id: "db-healthy",
        state: {
          lastBackupAt: new Date(NOW.getTime() - MIN_MS),
          walLagSeconds: 5,
          storageReachable: true,
          ...reported,
        },
      },
      {
        id: "db-wal",
        state: {
          lastBackupAt: new Date(NOW.getTime() - MIN_MS),
          walLagSeconds: 400,
          storageReachable: false,
          ...reported,
        },
      },
    ]),
    alert: (databaseId, alert) =>
      Effect.sync(() => {
        alerts.push([databaseId, alert.kind]);
      }),
  });
  await Effect.runPromise(runJob(backupAlertJob(Schedule.recurs(0))).pipe(Effect.provide(health)));
  expect(alerts.sort()).toEqual([
    ["db-stale", "backup_stale"],
    ["db-wal", "storage_unreachable"],
    ["db-wal", "wal_lag"],
  ]);
});

test("the renewal routine renews at 30 days, retries at 22 to 30, and alerts from 21 days", async () => {
  const renewed: string[] = [];
  const alerts: Array<readonly [string, string, string]> = [];
  const days = (n: number) => new Date(NOW.getTime() + n * DAY_MS);
  const port = Layer.succeed(CertificateRenewal, {
    now: Effect.succeed(NOW),
    certificates: Effect.succeed([
      { id: "far", hostname: "far.example.com", expiresAt: days(60) },
      { id: "due-ok", hostname: "ok.example.com", expiresAt: days(25) },
      { id: "due-fails", hostname: "fails.example.com", expiresAt: days(25) },
      { id: "alert-fails", hostname: "late.example.com", expiresAt: days(10) },
    ]),
    renew: (id) =>
      id === "due-ok"
        ? Effect.sync(() => {
            renewed.push(id);
          })
        : Effect.sync(() => {
            renewed.push(id);
          }).pipe(
            Effect.andThen(Effect.fail(new RenewalFailed({ cause: "ACME refused", fix: "retry" }))),
          ),
    alert: (id, cause, fix) =>
      Effect.sync(() => {
        alerts.push([id, cause, fix]);
      }),
  });
  await Effect.runPromise(runJob(renewalJob(Schedule.recurs(0))).pipe(Effect.provide(port)));
  expect(renewed.sort()).toEqual(["alert-fails", "due-fails", "due-ok"]);
  expect(alerts).toEqual([["alert-fails", "ACME refused", "retry"]]);
});

// Bug (assessed 2026-11-28, sc004 run): a verified custom domain never got its first certificate, because the renewal job only
// selects domains that already have one ("issuance is the domain's own flow", which has no RPC). Without a certificate no
// exposed service serves HTTPS. A domain with no certificate yet is issued by the job, and a failure is retried the next day.
test("the renewal routine issues the first certificate of a verified domain that has none, and retries it daily", async () => {
  const issued: string[] = [];
  const port = Layer.succeed(CertificateRenewal, {
    now: Effect.succeed(NOW),
    certificates: Effect.succeed([{ id: "new", hostname: "new.example.com", expiresAt: null }]),
    renew: (id) =>
      Effect.sync(() => {
        issued.push(id);
      }).pipe(
        Effect.andThen(Effect.fail(new RenewalFailed({ cause: "ACME refused", fix: "retry" }))),
      ),
    alert: () => Effect.void,
  });
  await Effect.runPromise(runJob(renewalJob(Schedule.recurs(0))).pipe(Effect.provide(port)));
  expect(issued).toEqual(["new"]);
});
