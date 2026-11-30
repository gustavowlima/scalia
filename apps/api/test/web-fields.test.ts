import { expect, test } from "bun:test";
import { Effect, Exit } from "effect";
import { Headers } from "effect/http";
import { mockAudit } from "evlog";
import type { ProcedureTag } from "@/authz/procedures";
import { generateKey } from "@/crypto/envelope";
import { buildHandlers, defaultPorts } from "@/rpc/handlers";
import type { Principal } from "@/rpc/ports";
import { createInMemoryStore, type Store } from "@/rpc/store";

// 002-web fields and scopes: service-scope secrets (FR-045), domain certificate expiry (FR-024), storage Object Lock,
// last test and dependents (FR-026), database consumers (FR-027), vm.services and the heartbeat (FR-033), member names
// and token owners (FR-029, FR-043).

const principals: Record<string, Principal> = {
  "tok-owner": { userId: "usr_owner", recentMfaAt: null },
  "tok-viewer": { userId: "usr_viewer", recentMfaAt: null },
  "tok-other": { userId: "usr_other", recentMfaAt: null },
};
const authenticator = { authenticate: async (token: string) => principals[token] ?? null };

const key = generateKey();
const withKey = {
  ...defaultPorts,
  authenticator,
  keys: { dataKey: async () => ({ ok: true as const, key }) },
};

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
  await store.members.put({
    id: "mem_other",
    userId: "usr_other",
    scopeType: "org",
    scopeId: "org_other",
    role: "owner",
  });
  await store.projects.put({ id: "prj_web", orgId: "org_acme", name: "Web", slug: "web" });
  await store.projects.put({ id: "prj_other", orgId: "org_other", name: "Other", slug: "other" });
  await store.environments.put({
    id: "env_prod",
    projectId: "prj_web",
    name: "production",
    kind: "standard",
  });
  await store.environments.put({
    id: "env_preview",
    projectId: "prj_web",
    name: "pr-1",
    kind: "preview",
  });
  await store.environments.put({
    id: "env_other",
    projectId: "prj_other",
    name: "production",
    kind: "standard",
  });
  const service = (id: string, envId: string, projectId: string) =>
    store.services.put({
      id,
      scope: { scopeType: "project", scopeId: projectId },
      envId,
      name: id,
      port: 8080,
      replicas: 1,
      exposed: true,
      healthCheck: { path: "/health", intervalSeconds: 10, timeoutSeconds: 2, threshold: 3 },
    });
  await service("svc_api", "env_prod", "prj_web");
  await service("svc_other", "env_other", "prj_other");
  await store.vms.put({
    id: "vm_1",
    orgId: "org_acme",
    name: "worker-1",
    roles: ["worker"],
    state: "ready",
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
// Result bodies are read loosely here: each test asserts the fields it names.
// biome-ignore lint/suspicious/noExplicitAny: loose read of a procedure result in a test
const successValue = (exit: Exit.Exit<unknown, unknown>): any =>
  Exit.isSuccess(exit) ? exit.value : undefined;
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

test("a service-scoped secret is set and listed for that service only @002-web @FR-045", async () => {
  const handlers = buildHandlers(await seed(), withKey);
  const set = await callAs(handlers, "tok-owner", "secret.set", {
    scopeType: "service",
    scopeId: "svc_api",
    name: "DATABASE_PASSWORD",
    value: "s3cret-value",
  });
  expect(Exit.isSuccess(set)).toBe(true);
  expect(successValue(set)).not.toHaveProperty("value");

  const listed = successValue(
    await callAs(handlers, "tok-viewer", "secret.list", {
      scopeType: "service",
      scopeId: "svc_api",
    }),
  );
  expect(listed.map((s: { name: string }) => s.name)).toEqual(["DATABASE_PASSWORD"]);
  expect(listed[0].scopeType).toBe("service");

  const orgScope = successValue(
    await callAs(handlers, "tok-viewer", "secret.list", { scopeType: "org", scopeId: "org_acme" }),
  );
  expect(orgScope).toEqual([]);
});

test("a service-scoped secret of a service in another organization is refused @002-web @FR-047", async () => {
  const handlers = buildHandlers(await seed(), withKey);
  const exit = await callAs(handlers, "tok-owner", "secret.list", {
    scopeType: "service",
    scopeId: "svc_other",
  });
  expect(failureOf(exit)?._tag).toBe("Forbidden");
});

test("domain.list returns the certificate expiry, null until one is issued @002-web @FR-024", async () => {
  const store = await seed();
  await store.domains.insert({
    id: "dom_issued",
    serviceId: "svc_api",
    host: "shop.example.test",
    kind: "custom",
    status: "active",
    verificationToken: "tok",
    expectedTxt: "_scalia.shop.example.test TXT tok",
    certExpiresAt: "2027-03-01T00:00:00.000Z",
  });
  await store.domains.insert({
    id: "dom_pending",
    serviceId: "svc_api",
    host: "new.example.test",
    kind: "custom",
    status: "pending_verification",
    verificationToken: "tok2",
    expectedTxt: "_scalia.new.example.test TXT tok2",
  });
  const handlers = buildHandlers(store, withKey);
  const listed = successValue(
    await callAs(handlers, "tok-viewer", "domain.list", { serviceId: "svc_api" }),
  );
  const byHost = Object.fromEntries(
    listed.map((d: { host: string; certExpiresAt: unknown }) => [d.host, d.certExpiresAt]),
  );
  expect(byHost["shop.example.test"]).toBe("2027-03-01T00:00:00.000Z");
  expect(byHost["new.example.test"]).toBeNull();
});

test("storage.list reports Object Lock, the last test and the databases that depend on it @002-web @FR-026", async () => {
  const store = await seed();
  const handlers = buildHandlers(store, {
    ...withKey,
    // An in-memory bucket with Object Lock on, so every probe step passes.
    storage: () => {
      const objects = new Map<string, string>();
      return {
        put: async (objectKey: string, body: string) => {
          objects.set(objectKey, body);
        },
        get: async (objectKey: string) => {
          const body = objects.get(objectKey);
          if (body === undefined) throw new Error("NoSuchKey");
          return body;
        },
        list: async (prefix: string) => [...objects.keys()].filter((k) => k.startsWith(prefix)),
        remove: async (objectKey: string) => {
          objects.delete(objectKey);
        },
        objectLockEnabled: async () => true,
      };
    },
  });
  // The credential secret has to exist for the connection to be probed.
  await callAs(handlers, "tok-owner", "secret.set", {
    scopeType: "org",
    scopeId: "org_acme",
    name: "STORAGE_ACCESS_KEY",
    value: "k",
  });
  const connected = await callAs(handlers, "tok-owner", "storage.connect", {
    orgId: "org_acme",
    name: "backups",
    endpoint: "https://s3.example.test",
    bucket: "scalia-backups",
    region: "us-east-1",
    prefix: "acme/shop/prod/db",
    credentialSecretName: "STORAGE_ACCESS_KEY",
    objectLock: true,
  });
  const storageId = successValue(connected).id;
  expect(successValue(connected).objectLock).toBe(true);
  // connect probes the bucket, so the test time is set at once.
  expect(typeof successValue(connected).lastTested).toBe("string");
  expect(successValue(connected).dependents).toEqual([]);

  await callAs(handlers, "tok-owner", "database.create", {
    envId: "env_prod",
    version: "18",
    sizeClass: "small",
    storageId,
  });
  const [listed] = successValue(
    await callAs(handlers, "tok-viewer", "storage.list", { orgId: "org_acme" }),
  );
  expect(listed.objectLock).toBe(true);
  expect(typeof listed.lastTested).toBe("string");
  expect(listed.dependents).toHaveLength(1);
});

test("database.update stores consumers from the same project and refuses another project @002-web @FR-027", async () => {
  const handlers = buildHandlers(await seed(), withKey);
  const created = successValue(
    await callAs(handlers, "tok-owner", "database.create", {
      envId: "env_preview",
      version: "18",
      sizeClass: "small",
    }),
  );
  const linked = await callAs(handlers, "tok-owner", "database.update", {
    id: created.id,
    consumers: ["svc_api"],
  });
  expect(successValue(linked).consumers).toEqual(["svc_api"]);

  const listed = successValue(
    await callAs(handlers, "tok-viewer", "database.list", { envId: "env_preview" }),
  );
  expect(listed[0].consumers).toEqual(["svc_api"]);

  const crossProject = await callAs(handlers, "tok-owner", "database.update", {
    id: created.id,
    consumers: ["svc_other"],
  });
  expect(failureOf(crossProject)?._tag).toBe("ValidationError");
  expect(failureOf(crossProject)?.field).toBe("consumers");
});

test("vm.services lists the services placed on a VM and refuses an unknown VM @002-web @FR-033", async () => {
  const handlers = buildHandlers(await seed(), withKey);
  const services = await callAs(handlers, "tok-viewer", "vm.services", { vmId: "vm_1" });
  expect(Exit.isSuccess(services)).toBe(true);
  expect(Array.isArray(successValue(services))).toBe(true);

  const unknown = await callAs(handlers, "tok-viewer", "vm.services", { vmId: "vm_missing" });
  expect(failureOf(unknown)?._tag).toBe("NotFound");
});

test("vm.get reports the heartbeat as null when the agent has not reported one @002-web @FR-033", async () => {
  const handlers = buildHandlers(await seed(), withKey);
  const vm = successValue(await callAs(handlers, "tok-viewer", "vm.get", { vmId: "vm_1" }));
  // The in-memory VM record carries no heartbeat, so the field is absent; the Postgres store returns null.
  expect(vm.lastSeenAt ?? null).toBeNull();
});

test("member.list names each member and apiToken.list names the owner of each token @002-web @FR-029 @FR-043", async () => {
  const store = await seed();
  // The in-memory store has no Better Auth users: the test supplies the person lookup the Postgres store reads.
  (store as { people: unknown }).people = {
    byEmail: async () => undefined,
    byId: async (userId: string) =>
      userId === "usr_owner"
        ? { id: userId, name: "Ana Owner", email: "ana@example.test" }
        : undefined,
  };
  const handlers = buildHandlers(store, withKey);
  const members = successValue(
    await callAs(handlers, "tok-viewer", "member.list", { scope: "org", id: "org_acme" }),
  );
  expect(members.find((m: { userId: string }) => m.userId === "usr_owner")?.name).toBe("Ana Owner");

  const created = await callAs(handlers, "tok-owner", "apiToken.create", {
    name: "ci",
    scopeType: "org",
    scopeId: "org_acme",
    role: "viewer",
    expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
  });
  expect(Exit.isSuccess(created)).toBe(true);
  const tokens = successValue(await callAs(handlers, "tok-owner", "apiToken.list", {}));
  const mine = tokens.find((t: { name: string }) => t.name === "ci");
  expect(mine.ownerId).toBe("usr_owner");
  expect(mine.ownerName).toBe("Ana Owner");
});

test("S17 member.list gives members of the scope each other's email, and a caller outside it gets none @002-web @FR-029", async () => {
  const store = await seed();
  (store as { people: unknown }).people = {
    byEmail: async () => undefined,
    byId: async (userId: string) => ({ id: userId, name: userId, email: `${userId}@example.test` }),
  };
  const handlers = buildHandlers(store, withKey);
  const members = successValue(
    await callAs(handlers, "tok-viewer", "member.list", { scope: "org", id: "org_acme" }),
  );
  expect(members.find((m: { userId: string }) => m.userId === "usr_owner")?.email).toBe(
    "usr_owner@example.test",
  );
  const outside = await callAs(handlers, "tok-other", "member.list", {
    scope: "org",
    id: "org_acme",
  });
  expect(Exit.isFailure(outside)).toBe(true);
  expect(failureOf(outside)?._tag).toBe("NotFound");
});

test("apiToken.create refuses a service scope, which tokens do not carry @002-web @FR-043", async () => {
  const handlers = buildHandlers(await seed(), withKey);
  const exit = await callAs(handlers, "tok-owner", "apiToken.create", {
    name: "svc",
    scopeType: "service",
    scopeId: "svc_api",
    role: "deployer",
    expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
  });
  expect(failureOf(exit)?._tag).toBe("ValidationError");
});

test("a denied service-scope call is recorded in the audit trail @002-web @FR-004", async () => {
  const handlers = buildHandlers(await seed(), withKey);
  const captured = mockAudit();
  try {
    await callAs(handlers, "tok-owner", "secret.set", {
      scopeType: "service",
      scopeId: "svc_other",
      name: "X_KEY",
      value: "v",
    });
    captured.assertAudit({ action: "secret.set", outcome: "denied" });
  } finally {
    captured.restore();
  }
});
