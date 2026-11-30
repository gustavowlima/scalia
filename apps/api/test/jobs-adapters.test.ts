import { expect, test } from "bun:test";
import { Effect, Layer, Logger, Schedule } from "effect";
import { AgentHub } from "@/agent/hub";
import { generateKey } from "@/crypto/envelope";
import { BackupHealth, backupAlertJob, evaluateBackup } from "@/databases/monitor";
import { AcmeGateway, accountThumbprint } from "@/domains/acme";
import { edgeRenewalPorts } from "@/domains/edge-routes";
import {
  type CertificateRecord,
  CertificateRenewal,
  RenewalFailed,
  renewalJob,
} from "@/domains/renew";
import { storeBackupHealth } from "@/jobs/backup-health";
import { acmeRenewal, certificateRenewalLayer } from "@/jobs/certificate-renewal";
import { runJob } from "@/jobs/runner";
import { createInMemoryStore, PanelStore } from "@/rpc/store";
import { accountKeyPem, fakeGateway, selfSignedPem, vmDeliveryKey } from "./support/acme-fakes";
import { fakeEdgeStore } from "./support/edge-fakes";

const DAY = 86_400_000;

const seededStore = async () => {
  const store = createInMemoryStore();
  await store.vms.put({
    id: "vm-1",
    orgId: "org-1",
    name: "db",
    roles: ["worker"],
    state: "ready",
  });
  await store.projects.put({ id: "p-1", orgId: "org-1", name: "app", slug: "app" });
  await store.environments.put({ id: "e-1", projectId: "p-1", name: "prod", kind: "standard" });
  await store.databases.put({
    id: "d-1",
    envId: "e-1",
    version: "18",
    sizeClass: "small",
    storageId: null,
    status: "running",
    lastBackupAt: null,
    walLagS: 3,
  });
  await store.databases.put({
    id: "d-2",
    envId: "e-1",
    version: "18",
    sizeClass: "small",
    storageId: null,
    status: "running",
    lastBackupAt: new Date(Date.now() - 60_000).toISOString(),
    walLagS: null,
  });
  return store;
};

test("the backup adapter lists every database under an organization that owns a VM, with its backup facts", async () => {
  const store = await seededStore();
  const databases = await Effect.runPromise(
    Effect.gen(function* () {
      const health = yield* BackupHealth;
      return yield* health.databases;
    }).pipe(
      Effect.provide(storeBackupHealth().pipe(Layer.provide(Layer.succeed(PanelStore, store)))),
    ),
  );
  const byId = new Map(databases.map((database) => [database.id, database.state]));
  expect([...byId.keys()].sort()).toEqual(["d-1", "d-2"]);
  // A record in the in-memory store has no creation time and has not reported: the database is old and silent.
  expect(byId.get("d-1")).toEqual({
    lastBackupAt: null,
    walLagSeconds: 3,
    storageReachable: true,
    factsReportedAt: null,
    createdAt: new Date(0),
    walGapFrom: null,
    walGapTo: null,
  });
  expect(byId.get("d-2")?.walLagSeconds).toBe(0);
  expect(byId.get("d-2")?.lastBackupAt).toBeInstanceOf(Date);
});

// Spec 005-database-backup-reliability: the facts the agent reported, and the creation time, reach the alert rules as dates.
test("the backup adapter hands the reported facts, the creation time and the WAL interval to the rules as dates @005-database-backup-reliability @FR-007", async () => {
  const store = await seededStore();
  await store.databases.put({
    id: "d-3",
    envId: "e-1",
    version: "18",
    sizeClass: "small",
    storageId: null,
    status: "running",
    lastBackupAt: "2026-11-30T09:00:00.000Z",
    walLagS: 4,
    factsReportedAt: "2026-11-30T12:00:00.000Z",
    createdAt: "2026-11-01T00:00:00.000Z",
    walGapFrom: "2026-11-30T10:00:00.000Z",
    walGapTo: null,
  });
  const databases = await Effect.runPromise(
    Effect.gen(function* () {
      const health = yield* BackupHealth;
      return yield* health.databases;
    }).pipe(
      Effect.provide(storeBackupHealth().pipe(Layer.provide(Layer.succeed(PanelStore, store)))),
    ),
  );
  expect(databases.find((database) => database.id === "d-3")?.state).toEqual({
    lastBackupAt: new Date("2026-11-30T09:00:00.000Z"),
    walLagSeconds: 4,
    storageReachable: true,
    factsReportedAt: new Date("2026-11-30T12:00:00.000Z"),
    createdAt: new Date("2026-11-01T00:00:00.000Z"),
    walGapFrom: new Date("2026-11-30T10:00:00.000Z"),
    walGapTo: null,
  });
});

// Bug preview-backup-alert: a preview database may have no backup storage, so it never has a backup, and the job logged
// "backup_stale" for it every minute. Such a database has nothing to watch; one with storage is watched as any other.
test("a preview database without backup storage is not watched; one with storage is", async () => {
  const store = await seededStore();
  await store.environments.put({ id: "e-pr", projectId: "p-1", name: "pr-1", kind: "preview" });
  const preview = {
    envId: "e-pr",
    version: "18",
    sizeClass: "small",
    status: "running",
    walLagS: null,
  };
  await store.databases.put({ ...preview, id: "d-pr", storageId: null, lastBackupAt: null });
  await store.databases.put({ ...preview, id: "d-pr-s", storageId: "s-1", lastBackupAt: null });
  const databases = await Effect.runPromise(
    Effect.gen(function* () {
      const health = yield* BackupHealth;
      return yield* health.databases;
    }).pipe(
      Effect.provide(storeBackupHealth().pipe(Layer.provide(Layer.succeed(PanelStore, store)))),
    ),
  );
  expect(databases.map((database) => database.id).sort()).toEqual(["d-1", "d-2", "d-pr-s"]);
});

test("the backup job evaluates each database and runs once per schedule step without failing", async () => {
  const store = await seededStore();
  const layer = storeBackupHealth().pipe(Layer.provide(Layer.succeed(PanelStore, store)));
  // The stale database (no backup yet) is the one the evaluation alerts on; the job itself must finish cleanly.
  const now = new Date();
  const stale = evaluateBackup(
    {
      lastBackupAt: null,
      walLagSeconds: 3,
      storageReachable: true,
      factsReportedAt: now,
      createdAt: new Date(0),
      walGapFrom: null,
      walGapTo: null,
    },
    now,
  );
  expect(stale.map((alert) => alert.kind)).toEqual(["backup_stale"]);
  await Effect.runPromise(runJob(backupAlertJob(Schedule.recurs(0))).pipe(Effect.provide(layer)));
});

test("the renewal job renews a certificate inside 30 days and leaves a certificate with more time alone", async () => {
  const now = Date.now();
  const certificates: CertificateRecord[] = [
    { id: "c-soon", hostname: "soon.example.com", expiresAt: new Date(now + 25 * DAY) },
    { id: "c-later", hostname: "later.example.com", expiresAt: new Date(now + 60 * DAY) },
  ];
  const renewed: string[] = [];
  const layer = certificateRenewalLayer({
    certificates: Effect.succeed(certificates),
    renewOne: (certificate) => Effect.sync(() => void renewed.push(certificate.id)),
  });
  await Effect.runPromise(runJob(renewalJob(Schedule.recurs(0))).pipe(Effect.provide(layer)));
  expect(renewed).toEqual(["c-soon"]);
});

test("a failed renewal does not stop the job, and renewing an unknown certificate is a RenewalFailed", async () => {
  const now = Date.now();
  const certificates: CertificateRecord[] = [
    { id: "c-1", hostname: "one.example.com", expiresAt: new Date(now + 10 * DAY) },
    { id: "c-2", hostname: "two.example.com", expiresAt: new Date(now + 12 * DAY) },
  ];
  const attempted: string[] = [];
  const layer = certificateRenewalLayer({
    certificates: Effect.succeed(certificates),
    renewOne: (certificate) =>
      Effect.sync(() => void attempted.push(certificate.id)).pipe(
        Effect.andThen(
          Effect.fail(new RenewalFailed({ cause: "no account", fix: "configure the account" })),
        ),
      ),
  });
  await Effect.runPromise(runJob(renewalJob(Schedule.recurs(0))).pipe(Effect.provide(layer)));
  expect(attempted.sort()).toEqual(["c-1", "c-2"]);

  const failure = await Effect.runPromise(
    Effect.flip(
      Effect.gen(function* () {
        const port = yield* CertificateRenewal;
        return yield* port.renew("missing");
      }).pipe(Effect.provide(layer)),
    ),
  );
  expect(failure).toBeInstanceOf(RenewalFailed);
});

test("an ACME renewal returns the sealed certificate and its expiry once every edge confirmed", async () => {
  const notAfter = new Date(Date.now() + 90 * DAY);
  const certificatePem = await selfSignedPem(notAfter);
  const gateway = fakeGateway({
    challengeTypes: ["http-01"],
    certificatePem,
    tokenFor: () => "T".repeat(43),
  });
  const delivery = await vmDeliveryKey();
  const renewal = acmeRenewal({
    status: "renewing",
    accountThumbprint: accountThumbprint(await accountKeyPem()),
    kek: generateKey(),
    edges: Effect.succeed([
      { id: "edge-a", healthy: true, deliveryPublicKey: delivery.publicKey },
      { id: "edge-b", healthy: true, deliveryPublicKey: delivery.publicKey },
    ]),
    publish: (entries) => Effect.succeed([...new Set(entries.map((entry) => entry.edgeId))]),
    withdraw: () => Effect.void,
    install: () => Effect.void,
  });
  const issued = await Effect.runPromise(
    renewal({
      id: "c-1",
      hostname: "app.example.com",
      expiresAt: new Date(Date.now() + 5 * DAY),
    }).pipe(Effect.provide(Layer.succeed(AcmeGateway, gateway.shape))),
  );
  expect(issued.names).toEqual(["app.example.com"]);
  expect(issued.notAfter.getTime()).toBe(Math.floor(notAfter.getTime() / 1000) * 1000);
});

test("an ACME renewal whose edge does not confirm is a RenewalFailed", async () => {
  const certificatePem = await selfSignedPem(new Date(Date.now() + 90 * DAY));
  const gateway = fakeGateway({
    challengeTypes: ["http-01"],
    certificatePem,
    tokenFor: () => "T".repeat(43),
  });
  const renewal = acmeRenewal({
    status: "renewing",
    accountThumbprint: accountThumbprint(await accountKeyPem()),
    kek: generateKey(),
    edges: Effect.succeed([{ id: "edge-a", healthy: true, deliveryPublicKey: null }]),
    publish: () => Effect.succeed([]),
    withdraw: () => Effect.void,
    install: () => Effect.void,
  });
  const failure = await Effect.runPromise(
    Effect.flip(
      renewal({ id: "c-1", hostname: "app.example.com", expiresAt: new Date() }).pipe(
        Effect.provide(Layer.succeed(AcmeGateway, gateway.shape)),
      ),
    ),
  );
  expect(failure).toBeInstanceOf(RenewalFailed);
  expect(failure.cause).toContain("edge-a");
});

test("a failed renewal logs its cause and fix at 25 days out, as a warning, and at 10 days, as an alert", async () => {
  const now = Date.now();
  const certificates: CertificateRecord[] = [
    { id: "c-25", hostname: "soon.example.com", expiresAt: new Date(now + 25 * DAY) },
    { id: "c-10", hostname: "late.example.com", expiresAt: new Date(now + 10 * DAY) },
  ];
  const layer = certificateRenewalLayer({
    certificates: Effect.succeed(certificates),
    renewOne: () =>
      Effect.fail(
        new RenewalFailed({ cause: "no account row", fix: "Delete the acme_account row" }),
      ),
  });
  const lines: string[] = [];
  const capture = Logger.make(({ message }) => {
    lines.push(String(message));
  });
  await Effect.runPromise(
    runJob(renewalJob(Schedule.recurs(0))).pipe(Effect.provide(layer), Effect.withLogger(capture)),
  );
  const warning = lines.find((line) => line.includes("soon.example.com"));
  expect(warning).toContain("no account row");
  expect(warning).toContain("Delete the acme_account row");
  const alert = lines.find((line) => line.includes("c-10"));
  expect(alert).toContain("no account row");
  expect(alert).toContain("Delete the acme_account row");
});

test("a renewal of a host whose organization has no edge VM refuses with the named cause before any challenge", async () => {
  const gateway = fakeGateway({
    challengeTypes: ["http-01"],
    certificatePem: "",
    tokenFor: () => "T".repeat(43),
  });
  // No edge is planned, so no agent call happens: the hub only has to exist.
  const hub = await Effect.runPromise(
    Effect.scoped(Effect.provide(Effect.service(AgentHub), AgentHub.layer)),
  );
  const ports = edgeRenewalPorts("app.example.com", {
    store: fakeEdgeStore({ orgOf: { "app.example.com": "org-1" }, vms: {}, targets: {} }),
    hub,
  });
  const renewal = acmeRenewal({
    status: "renewing",
    accountThumbprint: accountThumbprint(await accountKeyPem()),
    kek: generateKey(),
    ...ports,
  });
  const failure = await Effect.runPromise(
    Effect.flip(
      renewal({
        id: "c-1",
        hostname: "app.example.com",
        expiresAt: new Date(Date.now() + 5 * DAY),
      }).pipe(Effect.provide(Layer.succeed(AcmeGateway, gateway.shape))),
    ),
  );
  expect(failure).toBeInstanceOf(RenewalFailed);
  expect(failure.cause).toContain("no edge VM in the ready state");
  expect(failure.fix).toContain("edge role");
});
