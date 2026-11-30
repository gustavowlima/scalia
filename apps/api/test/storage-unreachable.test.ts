import { expect, test } from "bun:test";
import { Effect, Exit, Layer } from "effect";
import { Headers } from "effect/http";
import type { ProcedureTag } from "@/authz/procedures";
import { generateKey } from "@/crypto/envelope";
import { BackupHealth } from "@/databases/monitor";
import { storeBackupHealth } from "@/jobs/backup-health";
import { buildHandlers, defaultPorts } from "@/rpc/handlers";
import { PanelStore } from "@/rpc/store";
import { authenticator, seededStore } from "./support/web-rpc";

// S13 "storage unreachable": a failed storage test is recorded on the connection, database.list reports it on each database
// that backs up there, and the backup alerts read the same fact. A passing test clears it.

type AnyHandler = (payload: unknown, options: unknown) => Effect.Effect<unknown, unknown>;
const callAs = (handlers: ReturnType<typeof buildHandlers>, tag: ProcedureTag, payload: unknown) =>
  Effect.runPromiseExit(
    (handlers[tag] as unknown as AnyHandler)(payload, {
      headers: Headers.fromInput({ authorization: "Bearer tok-owner" }),
    }),
  );
// Results are read loosely: each assertion names the fields it checks.
// biome-ignore lint/suspicious/noExplicitAny: loose read of a procedure result in a test
const successValue = (exit: Exit.Exit<unknown, unknown>): any =>
  Exit.isSuccess(exit) ? exit.value : undefined;

test("a failed storage test shows on the databases that back up there, until a test passes @002-web @FR-051", async () => {
  const store = await seededStore();
  await store.vms.put({
    id: "vm_1",
    orgId: "org_acme",
    name: "db",
    roles: ["worker"],
    state: "ready",
  });
  let failing = false;
  const objects = new Map<string, string>();
  const key = generateKey();
  const handlers = buildHandlers(store, {
    ...defaultPorts,
    authenticator,
    keys: { dataKey: async () => ({ ok: true as const, key }) },
    // An in-memory bucket with Object Lock on; when failing, every write is refused as an unreachable endpoint would.
    storage: () => ({
      put: async (objectKey: string, body: string) => {
        if (failing) throw new Error("connect ECONNREFUSED");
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
    }),
  });
  await callAs(handlers, "secret.set", {
    scopeType: "org",
    scopeId: "org_acme",
    name: "STORAGE_ACCESS_KEY",
    value: "k",
  });
  const storageId = successValue(
    await callAs(handlers, "storage.connect", {
      orgId: "org_acme",
      name: "backups",
      endpoint: "https://s3.example.test",
      bucket: "scalia-backups",
      region: "us-east-1",
      prefix: "acme/web/prod/db",
      credentialSecretName: "STORAGE_ACCESS_KEY",
      objectLock: true,
    }),
  ).id;
  await callAs(handlers, "database.create", {
    envId: "env_prod",
    version: "18",
    sizeClass: "small",
    storageId,
  });
  const listed = async () =>
    successValue(await callAs(handlers, "database.list", { envId: "env_prod" }))[0].backupStorage;
  const alertsSeeReachable = () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const health = yield* BackupHealth;
        return (yield* health.databases).map((database) => database.state.storageReachable);
      }).pipe(
        Effect.provide(storeBackupHealth().pipe(Layer.provide(Layer.succeed(PanelStore, store)))),
      ),
    );

  expect(await listed()).toMatchObject({ name: "backups", reachable: true });

  failing = true;
  const refused = await callAs(handlers, "storage.validate", { storageId });
  expect(Exit.isFailure(refused)).toBe(true);
  const unreachable = await listed();
  expect(unreachable).toMatchObject({ name: "backups", reachable: false });
  expect(typeof unreachable.lastTested).toBe("string");
  expect(await alertsSeeReachable()).toEqual([false]);

  failing = false;
  expect(Exit.isSuccess(await callAs(handlers, "storage.validate", { storageId }))).toBe(true);
  expect(await listed()).toMatchObject({ reachable: true });
  expect(await alertsSeeReachable()).toEqual([true]);
});

test("a database without backup storage has no backupStorage, and keeps its schedule defaults @002-web @FR-050", async () => {
  const store = await seededStore();
  const handlers = buildHandlers(store, { ...defaultPorts, authenticator });
  await callAs(handlers, "database.create", {
    envId: "env_preview",
    version: "18",
    sizeClass: "small",
  });
  const [database] = successValue(
    await callAs(handlers, "database.list", { envId: "env_preview" }),
  );
  expect(database).not.toHaveProperty("backupStorage");
  expect(database.backup).toEqual({ fullEvery: "daily", expireAfterDays: 14 });
});
