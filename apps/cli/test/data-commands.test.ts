import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BunHttpServer, BunServices } from "@effect/platform-bun";
import {
  DatabaseCreateRequest,
  DatabaseDeleteRequest,
  DatabaseGetRequest,
  DatabaseListRequest,
  DatabaseRestoreRequest,
  DatabaseSummary,
  Environment,
  EnvListRequest,
  ManagedDatabase,
  Project,
  ProjectListRequest,
  RestoreConfirmRequest,
  RestoreDiscardRequest,
  RestoreJob,
  StorageConnection,
  StorageConnectRequest,
  StorageListRequest,
} from "@scalia/contracts";
import { Effect, type FileSystem, Layer, ManagedRuntime, type Path, Schema } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { Rpc, RpcGroup, RpcSerialization, RpcServer } from "effect/rpc";
import type { PlatError } from "@/client";
import { writeConfig } from "@/config";
import { panelClient } from "@/rpc-client";

// T070: storage connect, db create/get/delete and restore start/confirm/discard call the panel's procedures.
const FakeGroup = RpcGroup.make(
  Rpc.make("project.list", { payload: ProjectListRequest, success: Schema.Array(Project) }),
  Rpc.make("env.list", { payload: EnvListRequest, success: Schema.Array(Environment) }),
  Rpc.make("storage.list", {
    payload: StorageListRequest,
    success: Schema.Array(StorageConnection),
  }),
  Rpc.make("storage.connect", { payload: StorageConnectRequest, success: StorageConnection }),
  Rpc.make("database.create", { payload: DatabaseCreateRequest, success: ManagedDatabase }),
  Rpc.make("database.get", { payload: DatabaseGetRequest, success: ManagedDatabase }),
  Rpc.make("database.list", {
    payload: DatabaseListRequest,
    success: Schema.Array(DatabaseSummary),
  }),
  Rpc.make("database.delete", { payload: DatabaseDeleteRequest, success: Schema.Void }),
  Rpc.make("database.restore", { payload: DatabaseRestoreRequest, success: RestoreJob }),
  Rpc.make("restore.confirm", { payload: RestoreConfirmRequest, success: RestoreJob }),
  Rpc.make("restore.discard", { payload: RestoreDiscardRequest, success: RestoreJob }),
);
const asked: Array<{ readonly tag: string; readonly payload: unknown }> = [];
const record = <A>(tag: string, payload: unknown, answer: A) =>
  Effect.sync(() => {
    asked.push({ tag, payload });
    return answer;
  });
const storage = {
  id: "st-1",
  orgId: "org-1",
  name: "backups",
  endpoint: "https://s3.example",
  bucket: "b",
  status: "validated",
};
const database = {
  id: "db-1",
  envId: "env-1",
  version: "18",
  sizeClass: "small",
  storageId: "st-1",
  status: "running",
};
const job = (status: string) => ({
  id: "rs-1",
  databaseId: "db-1",
  pointInTime: "2026-11-29T01:00:00Z",
  status,
});
const handlers = FakeGroup.toLayer({
  "project.list": () =>
    Effect.succeed([{ id: "proj-1", orgId: "org-1", name: "web", slug: "web" }]),
  "env.list": () =>
    Effect.succeed([
      { id: "env-1", projectId: "proj-1", name: "production", kind: "standard" as const },
    ]),
  "storage.list": () => Effect.succeed([storage]),
  "storage.connect": (payload) => record("storage.connect", payload, storage),
  "database.create": (payload) => record("database.create", payload, database),
  "database.get": () => Effect.succeed(database),
  "database.list": () =>
    Effect.succeed([{ ...database, lastBackupAt: null, walLagS: null, tunnel: true }]),
  "database.delete": (payload) => record("database.delete", payload, undefined),
  "database.restore": (payload) => record("database.restore", payload, job("validating")),
  "restore.confirm": (payload) => record("restore.confirm", payload, job("switched")),
  "restore.discard": (payload) => record("restore.discard", payload, job("discarded")),
});
const runtime = ManagedRuntime.make(
  HttpRouter.serve(
    RpcServer.layerHttp({ group: FakeGroup, path: "/rpc", protocol: "http" }).pipe(
      Layer.provide(handlers),
      Layer.provide(RpcSerialization.layerJson),
    ),
    { disableLogger: true },
  ).pipe(Layer.provideMerge(BunHttpServer.layer({ port: 0 }))),
);
type FilesEffect<A, E> = Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>;
const run = <A, E>(effect: FilesEffect<A, E>) =>
  Effect.runPromise(effect.pipe(Effect.provide(BunServices.layer)));
const refusal = <A>(effect: FilesEffect<A, PlatError>) => run(Effect.flip(effect));

let dir = "";
let url = "";
beforeAll(async () => {
  const server = await runtime.runPromise(HttpServer.HttpServer);
  if (server.address._tag === "UnixPathAddress") throw new Error("TCP only");
  url = `http://127.0.0.1:${server.address.port}`;
});
afterAll(async () => {
  await runtime.dispose();
  Reflect.deleteProperty(process.env, "SCALIA_CONFIG_DIR");
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  asked.length = 0;
  dir = mkdtempSync(join(tmpdir(), "scalia-data-"));
  process.env.SCALIA_CONFIG_DIR = dir;
  await run(writeConfig({ panelUrl: url, panelToken: "token-1", orgId: "org-1" }));
});

test("storage connect sends the region, the credential secret and Object Lock on by default", async () => {
  await run(
    panelClient.connectStorage({
      name: "backups",
      endpoint: "https://s3.example",
      bucket: "b",
      region: "us-east-1",
      credentialSecretName: "S3_CREDENTIAL",
      objectLock: true,
    }),
  );
  const sent = Schema.decodeUnknownSync(StorageConnectRequest)(asked[0]?.payload);
  expect([sent.region, sent.credentialSecretName, sent.objectLock, sent.orgId]).toEqual([
    "us-east-1",
    "S3_CREDENTIAL",
    true,
    "org-1",
  ]);
});

test("db create resolves the environment and the storage by name", async () => {
  const created = await run(
    panelClient.createDatabase({
      env: "web/production",
      version: "18",
      sizeClass: "small",
      storage: "backups",
    }),
  );
  expect(created.id).toBe("db-1");
  const sent = Schema.decodeUnknownSync(DatabaseCreateRequest)(asked[0]?.payload);
  expect([sent.envId, sent.storageId, sent.version]).toEqual(["env-1", "st-1", "18"]);
  expect(
    (await refusal(panelClient.createDatabase({ env: "web", version: "18", sizeClass: "small" })))
      .fix,
  ).toContain("<project>/<environment>");
});

test("db get carries the tunnel switch from the environment's list, and delete sends the id", async () => {
  const found = await run(panelClient.getDatabase({ id: "db-1" }));
  expect(found).toEqual({ id: "db-1", name: "db-1", status: "running", tunnelEnabled: true });
  await run(panelClient.deleteDatabase({ id: "db-1" }));
  expect(Schema.decodeUnknownSync(DatabaseDeleteRequest)(asked.at(-1)?.payload).databaseId).toBe(
    "db-1",
  );
});

test("a restore is prepared, then confirmed or discarded, each by its id", async () => {
  const prepared = await run(
    panelClient.restoreDatabase({ db: "db-1", at: "2026-11-29T01:00:00Z" }),
  );
  expect(prepared.status).toBe("validating");
  expect((await run(panelClient.confirmRestore({ id: "rs-1" }))).status).toBe("switched");
  expect((await run(panelClient.discardRestore({ id: "rs-1" }))).status).toBe("discarded");
  expect(asked.map((call) => call.tag)).toEqual([
    "database.restore",
    "restore.confirm",
    "restore.discard",
  ]);
});
