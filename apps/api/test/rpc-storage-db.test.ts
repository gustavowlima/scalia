type Shape = { readonly id: string; readonly phase?: string; readonly status?: string };

import { expect, test } from "bun:test";
import { Effect, Exit } from "effect";
import { Headers } from "effect/http";
import { mockAudit } from "evlog";
import type { ProcedureTag } from "@/authz/procedures";
import type { RestoreDriver } from "@/databases/restore";
import { buildHandlers, defaultPorts } from "@/rpc/handlers";
import type { Principal } from "@/rpc/ports";
import { createInMemoryStore, type Store } from "@/rpc/store";
import type { StorageProbePort } from "@/storage/connection";

const principals: Record<string, Principal> = {
  "tok-owner": { userId: "usr_owner", recentMfaAt: null },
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
  await store.projects.put({ id: "prj_web", orgId: "org_acme", name: "Web", slug: "web" });
  await store.environments.put({
    id: "env_prod",
    projectId: "prj_web",
    name: "production",
    kind: "standard",
  });
  await store.environments.put({
    id: "env_pr",
    projectId: "prj_web",
    name: "pr-12",
    kind: "preview",
  });
  return store;
};

type AnyHandler = (payload: unknown, options: unknown) => Effect.Effect<unknown, unknown>;
const callAs = (handlers: ReturnType<typeof buildHandlers>, tag: ProcedureTag, payload: unknown) =>
  Effect.runPromiseExit(
    (handlers[tag] as unknown as AnyHandler)(payload, {
      headers: Headers.fromInput({ authorization: "Bearer tok-owner" }),
    }),
  );
const valueOfExit = <A>(exit: Exit.Exit<unknown, unknown>): A | undefined =>
  Exit.isSuccess(exit) ? (exit.value as A) : undefined;
const failureOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit)
    ? (exit.cause.reasons.find((reason) => reason._tag === "Fail")?.error as
        | { readonly _tag?: string; readonly cause?: string; readonly fix?: string }
        | undefined)
    : undefined;

// An in-memory bucket. failWrite makes the write step fail the way S3 refuses a denied PutObject.
const fakeBucket = (failWrite = false): StorageProbePort => {
  const objects = new Map<string, string>();
  return {
    put: async (key, body) => {
      if (failWrite) throw new Error("AccessDenied: s3:PutObject");
      objects.set(key, body);
    },
    get: async (key) => {
      const body = objects.get(key);
      if (body === undefined) throw new Error("NoSuchKey");
      return body;
    },
    list: async (prefix) => [...objects.keys()].filter((key) => key.startsWith(prefix)),
    remove: async (key) => {
      objects.delete(key);
    },
    objectLockEnabled: async () => false,
  };
};

const connectInput = {
  orgId: "org_acme",
  name: "backups",
  endpoint: "https://s3.example.com",
  bucket: "scalia-backups",
  region: "us-east-1",
  prefix: "acme/shop/prod/db",
  credentialSecretName: "STORAGE_ACCESS_KEY",
  objectLock: false,
};

test("storage.connect with a failing write step is refused and the write step is named", async () => {
  const handlers = buildHandlers(await seed(), {
    ...defaultPorts,
    authenticator,
    storage: () => fakeBucket(true),
  });
  const captured = mockAudit();
  try {
    const exit = await callAs(handlers, "storage.connect", connectInput);
    expect(failureOf(exit)?._tag).toBe("StorageTestFailed");
    expect(failureOf(exit)?.cause).toContain("write step failed");
    // The provider's AccessDenied text stays out of the response; the fixed cause names the step.
    expect(failureOf(exit)?.cause).toContain("the object store did not accept the request");
    expect(failureOf(exit)?.cause).not.toContain("AccessDenied");
    captured.assertAudit({ action: "storage.connect", outcome: "denied" });
  } finally {
    captured.restore();
  }
});

test("database.create without a validated storage connection outside preview is refused", async () => {
  const handlers = buildHandlers(await seed(), { ...defaultPorts, authenticator });
  const captured = mockAudit();
  try {
    const exit = await callAs(handlers, "database.create", {
      envId: "env_prod",
      version: "18",
      sizeClass: "small",
    });
    expect(failureOf(exit)?._tag).toBe("StorageRequired");
    captured.assertAudit({ action: "database.create", outcome: "denied" });
  } finally {
    captured.restore();
  }
});

test("a preview database needs no storage connection", async () => {
  const handlers = buildHandlers(await seed(), { ...defaultPorts, authenticator });
  const exit = await callAs(handlers, "database.create", {
    envId: "env_pr",
    version: "18",
    sizeClass: "nano",
  });
  expect(valueOfExit(exit)).toMatchObject({ envId: "env_pr", status: "creating", storageId: null });
});

// A restore driver that records each call. failSwitch makes the switch step fail.
const restoreDriver = () => {
  const calls: Array<string> = [];
  const state = { failSwitch: false };
  const driver: RestoreDriver = {
    restore: async () => {
      calls.push("restore");
    },
    validate: async () => {
      calls.push("validate");
      return true;
    },
    switchTo: async () => {
      calls.push("switch");
      if (state.failSwitch) throw new Error("switch refused by the test");
    },
    discard: async () => {
      calls.push("discard");
    },
  };
  return { driver, calls, state };
};

test("a restore waits in awaiting_confirmation until restore.confirm, and a failed switch leaves it there", async () => {
  const store = await seed();
  const { driver, calls, state } = restoreDriver();
  const handlers = buildHandlers(store, {
    ...defaultPorts,
    authenticator,
    storage: () => fakeBucket(),
    restore: driver,
  });
  await callAs(handlers, "storage.connect", connectInput);
  const storage = (await store.storage.list("org_acme"))[0];
  const created = await callAs(handlers, "database.create", {
    envId: "env_prod",
    version: "18",
    sizeClass: "small",
    storageId: storage?.id,
  });
  const databaseId = valueOfExit<Shape>(created)?.id ?? "";

  const restore = await callAs(handlers, "database.restore", {
    databaseId,
    pointInTime: new Date(Date.now() - 3_600_000).toISOString(),
  });
  const restoreId = valueOfExit<Shape>(restore)?.id ?? "";
  expect(valueOfExit<Shape>(restore)?.status).toBe("awaiting_confirmation");
  expect(calls).toEqual(["restore", "validate"]);

  state.failSwitch = true;
  const failed = await callAs(handlers, "restore.confirm", { restoreId });
  expect(failureOf(failed)?._tag).toBe("Conflict");
  expect((await store.restores.get(restoreId))?.job.phase).toBe("awaiting_confirmation");

  state.failSwitch = false;
  const confirmed = await callAs(handlers, "restore.confirm", { restoreId });
  expect(valueOfExit<Shape>(confirmed)?.status).toBe("switched");
  expect(calls).toEqual(["restore", "validate", "switch", "switch"]);
});

test("database.restore refuses a point in time outside the retention window", async () => {
  const store = await seed();
  const { driver } = restoreDriver();
  const handlers = buildHandlers(store, {
    ...defaultPorts,
    authenticator,
    storage: () => fakeBucket(),
    restore: driver,
  });
  await callAs(handlers, "storage.connect", connectInput);
  const storage = (await store.storage.list("org_acme"))[0];
  const created = await callAs(handlers, "database.create", {
    envId: "env_prod",
    version: "18",
    sizeClass: "small",
    storageId: storage?.id,
  });
  const exit = await callAs(handlers, "database.restore", {
    databaseId: valueOfExit<Shape>(created)?.id ?? "",
    pointInTime: new Date(Date.now() - 30 * 86_400_000).toISOString(),
  });
  expect(failureOf(exit)?._tag).toBe("OutsideRetention");
});

test("storage.remove is refused while a database uses the connection", async () => {
  const store = await seed();
  const { driver } = restoreDriver();
  const handlers = buildHandlers(store, {
    ...defaultPorts,
    authenticator,
    storage: () => fakeBucket(),
    restore: driver,
  });
  await callAs(handlers, "storage.connect", connectInput);
  const storage = (await store.storage.list("org_acme"))[0];
  await callAs(handlers, "database.create", {
    envId: "env_prod",
    version: "18",
    sizeClass: "small",
    storageId: storage?.id,
  });
  const exit = await callAs(handlers, "storage.remove", { storageId: storage?.id ?? "" });
  expect(failureOf(exit)?._tag).toBe("InUse");
});
