type Shape = { readonly id: string; readonly phase?: string; readonly status?: string };

import { expect, test } from "bun:test";
import { Effect, Exit, Fiber } from "effect";
import { Headers } from "effect/http";
import type { DrainContext } from "evlog";
import { createAuditDrain, createInMemoryChainState } from "@/audit/pipeline";
import type { ProcedureTag } from "@/authz/procedures";
import type { ReplicaDriver } from "@/deploy/driver";
import { buildHandlers, defaultPorts } from "@/rpc/handlers";
import type { Principal } from "@/rpc/ports";
import { createInMemoryStore, type Store } from "@/rpc/store";

const principals: Record<string, Principal> = {
  "tok-owner": { userId: "usr_owner", recentMfaAt: null },
  "tok-viewer": { userId: "usr_viewer", recentMfaAt: null },
};
const authenticator = { authenticate: async (token: string) => principals[token] ?? null };

const seed = async (): Promise<Store> => {
  const store = createInMemoryStore();
  await store.members.put({
    id: "mem_owner",
    userId: "usr_owner",
    scopeType: "org",
    scopeId: "org_acme",
    role: "owner",
  });
  await store.members.put({
    id: "mem_viewer",
    userId: "usr_viewer",
    scopeType: "org",
    scopeId: "org_acme",
    role: "viewer",
  });
  await store.projects.put({ id: "prj_web", orgId: "org_acme", name: "Web", slug: "web" });
  await store.environments.put({
    id: "env_prod",
    projectId: "prj_web",
    name: "production",
    kind: "standard",
  });
  await store.services.put({
    id: "svc_web",
    envId: "env_prod",
    scope: { scopeType: "project", scopeId: "prj_web" },
  });
  return store;
};

type AnyHandler = (payload: unknown, options: unknown) => Effect.Effect<unknown, unknown>;
const callAs = (
  handlers: ReturnType<typeof buildHandlers>,
  token: string,
  tag: ProcedureTag,
  payload: unknown,
) =>
  Effect.runPromiseExit(
    (handlers[tag] as unknown as AnyHandler)(payload, {
      headers: Headers.fromInput({ authorization: `Bearer ${token}` }),
    }),
  );
const valueOfExit = <A>(exit: Exit.Exit<unknown, unknown>): A | undefined =>
  Exit.isSuccess(exit) ? (exit.value as A) : undefined;
const failureOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit)
    ? (exit.cause.reasons.find((reason) => reason._tag === "Fail")?.error as
        | {
            readonly _tag?: string;
            readonly cause?: string;
            readonly fix?: string;
            readonly field?: string;
          }
        | undefined)
    : undefined;

test("domain.add refuses an IP literal with a ValidationError on host", async () => {
  const handlers = buildHandlers(await seed(), { ...defaultPorts, authenticator });
  const exit = await callAs(handlers, "tok-owner", "domain.add", {
    serviceId: "svc_web",
    host: "10.0.0.1",
  });
  expect(failureOf(exit)?._tag).toBe("ValidationError");
  expect(failureOf(exit)?.field).toBe("host");
});

// Builds a hash-chained trail with the same drain the server installs, then mirrors it into the store.
const chainedTrail = async (count: number): Promise<ReadonlyArray<DrainContext>> => {
  const records: Array<DrainContext> = [];
  const drain = createAuditDrain(async (ctx) => {
    records.push(ctx);
  }, createInMemoryChainState());
  for (let index = 0; index < count; index++) {
    await drain({
      event: {
        timestamp: new Date(Date.UTC(2026, 10, 27, 12, index)).toISOString(),
        level: "info",
        service: "scalia-api",
        environment: "test",
        audit: {
          action: "domain.add",
          actor: { type: "user", id: "usr_owner" },
          // The organization the record belongs to: export is per organization now (audit/tenant.ts).
          target: { type: "domain", id: `d${index}`, tenantId: "org_acme" },
          outcome: "success",
        },
      },
    });
  }
  return records;
};

const exportRange = { orgId: "org_acme", from: "2026-01-01T00:00:00Z", to: "2027-01-01T00:00:00Z" };

test("audit.export returns the events of an untampered chain", async () => {
  const store = await seed();
  const records = await chainedTrail(3);
  for (const record of records) {
    await store.auditChain.append(record);
    await store.audit.append({
      id: record.event.audit?.hash ?? "",
      actor: "user:usr_owner",
      action: "domain.add",
      target: "domain:x",
      result: "success",
      at: record.event.timestamp,
    });
  }
  const handlers = buildHandlers(store, { ...defaultPorts, authenticator });
  const exit = await callAs(handlers, "tok-owner", "audit.export", exportRange);
  expect(valueOfExit<ReadonlyArray<unknown>>(exit)).toHaveLength(3);
});

test("audit.export reports the first broken index on a tampered record", async () => {
  const store = await seed();
  const records = await chainedTrail(3);
  const tampered = records[1];
  if (tampered?.event.audit === undefined)
    throw new Error("the trail has no audit field at index 1");
  tampered.event.audit.outcome = "denied";
  for (const record of records) {
    await store.auditChain.append(record);
    await store.audit.append({
      id: record.event.audit?.hash ?? "",
      actor: "user:usr_owner",
      action: "domain.add",
      target: "domain:x",
      result: "success",
      at: record.event.timestamp,
    });
  }
  const handlers = buildHandlers(store, { ...defaultPorts, authenticator });
  const exit = await callAs(handlers, "tok-owner", "audit.export", exportRange);
  expect(failureOf(exit)?._tag).toBe("Conflict");
  expect(failureOf(exit)?.cause).toContain("index 1");
});

test("audit.query refuses a viewer with Forbidden", async () => {
  const handlers = buildHandlers(await seed(), { ...defaultPorts, authenticator });
  const exit = await callAs(handlers, "tok-viewer", "audit.query", { orgId: "org_acme" });
  expect(failureOf(exit)?._tag).toBe("Forbidden");
});

test("vm.decommission is refused while the VM still has replicas", async () => {
  const store = await seed();
  await store.vms.put({
    id: "vm_1",
    orgId: "org_acme",
    name: "worker-1",
    roles: ["worker"],
    state: "draining",
  });
  await store.replicas.put({ id: "rep_1", vmId: "vm_1" });
  const handlers = buildHandlers(store, { ...defaultPorts, authenticator });
  const exit = await callAs(handlers, "tok-owner", "vm.decommission", { vmId: "vm_1" });
  expect(failureOf(exit)?._tag).toBe("DrainWouldBreakAvailability");
  expect(failureOf(exit)?.cause).toContain("still runs 1 replica");
});

const digest = `sha256:${"a".repeat(64)}`;

test("deploy.start with the default driver ends rolled_back with the no VM driver cause", async () => {
  const store = await seed();
  const handlers = buildHandlers(store, { ...defaultPorts, authenticator });
  const exit = await callAs(handlers, "tok-owner", "deploy.start", {
    serviceId: "svc_web",
    imageDigest: digest,
  });
  const operation = valueOfExit<Shape>(exit);
  expect(operation?.phase).toBe("rolled_back");
  const stored = await store.operations.get(operation?.id ?? "");
  expect(stored?.phase).toBe("rolled_back");
  expect(stored?.error?.cause).toContain("no VM driver is configured");
  const releases = await store.releases.list("svc_web");
  expect(releases.map((release) => release.status)).toEqual(["failed"]);
});

// Bug deploy-promotion-interrupted: the CLI waits 30 s for deploy.start, which holds the request for the whole operation. A
// deploy past 30 s lost its caller, the handler fiber was interrupted after the operation finished, and the release stayed
// deploying though the operation was done. The operation and its promotion finish whatever the caller does.
test("a deploy whose caller leaves mid-operation still makes its release live", async () => {
  const store = await seed();
  const ok = async () => ({ ok: true as const });
  let started = () => {};
  const scaling = new Promise<void>((resolve) => {
    started = resolve;
  });
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const replicas: ReplicaDriver = {
    scaleNew: async () => {
      started();
      await gate;
      return { ok: true };
    },
    awaitHealth: ok,
    shiftTraffic: ok,
    rollback: ok,
  };
  const handlers = buildHandlers(store, { ...defaultPorts, authenticator, replicas });
  const fiber = Effect.runFork(
    (handlers["deploy.start"] as unknown as AnyHandler)(
      { serviceId: "svc_web", imageDigest: digest },
      { headers: Headers.fromInput({ authorization: "Bearer tok-owner" }) },
    ),
  );
  await scaling;
  const interrupted = Effect.runPromise(Fiber.interrupt(fiber));
  release();
  await interrupted;
  await Bun.sleep(20);
  const statuses = (await store.releases.list("svc_web")).map((item) => item.status);
  expect(statuses).toEqual(["live"]);
});

test("deploy.start with a driver that completes makes the release live", async () => {
  const store = await seed();
  const ok = async () => ({ ok: true as const });
  const replicas: ReplicaDriver = { scaleNew: ok, awaitHealth: ok, shiftTraffic: ok, rollback: ok };
  const handlers = buildHandlers(store, { ...defaultPorts, authenticator, replicas });
  const exit = await callAs(handlers, "tok-owner", "deploy.start", {
    serviceId: "svc_web",
    imageDigest: digest,
  });
  expect(valueOfExit<Shape>(exit)?.phase).toBe("done");
  const listed = await callAs(handlers, "tok-owner", "release.list", { serviceId: "svc_web" });
  expect(
    valueOfExit<ReadonlyArray<{ readonly status: string }>>(listed)?.map(
      (release) => release.status,
    ),
  ).toEqual(["live"]);
});

// spec database-delete (FR-001): database.delete records the database as deleting; the removal loop (databases/remove.ts)
// takes it off its VM and only then removes the row. Before, the row went at once and the instance stayed on the VM.
test("database.delete marks the database deleting instead of removing its row", async () => {
  const store = await seed();
  await store.databases.put({
    id: "db_1",
    envId: "env_prod",
    version: "18",
    sizeClass: "small",
    storageId: null,
    status: "ready",
  });
  const handlers = buildHandlers(store, { ...defaultPorts, authenticator });
  const exit = await callAs(handlers, "tok-owner", "database.delete", {
    databaseId: "db_1",
    idempotencyKey: "k-1",
  });
  expect(Exit.isSuccess(exit)).toBe(true);
  expect((await store.databases.get("db_1"))?.status).toBe("deleting");
});
