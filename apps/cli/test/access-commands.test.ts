import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BunHttpServer, BunServices } from "@effect/platform-bun";
import {
  ApiTokenCreated,
  ApiTokenCreateRequest,
  AuditEvent,
  AuditQueryRequest,
  Environment,
  EnvListRequest,
  Project,
  ProjectListRequest,
  SecretDeleteRequest,
  SecretListRequest,
  SecretMeta,
  SecretSetRequest,
  Service,
  ServiceListRequest,
} from "@scalia/contracts";
import { Effect, type FileSystem, Layer, ManagedRuntime, type Path, Schema } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { Rpc, RpcGroup, RpcSerialization, RpcServer } from "effect/rpc";
import type { PlatError } from "@/client";
import { writeConfig } from "@/config";
import { panelClient } from "@/rpc-client";

// T058 (secret list/delete and service scope), T052 (token create), T086 (audit query/export) against a fake panel.
const FakeGroup = RpcGroup.make(
  Rpc.make("project.list", { payload: ProjectListRequest, success: Schema.Array(Project) }),
  Rpc.make("env.list", { payload: EnvListRequest, success: Schema.Array(Environment) }),
  Rpc.make("service.list", { payload: ServiceListRequest, success: Schema.Array(Service) }),
  Rpc.make("secret.set", { payload: SecretSetRequest, success: SecretMeta }),
  Rpc.make("secret.list", { payload: SecretListRequest, success: Schema.Array(SecretMeta) }),
  Rpc.make("secret.delete", { payload: SecretDeleteRequest, success: Schema.Void }),
  Rpc.make("apiToken.create", { payload: ApiTokenCreateRequest, success: ApiTokenCreated }),
  Rpc.make("audit.query", { payload: AuditQueryRequest, success: Schema.Array(AuditEvent) }),
  Rpc.make("audit.export", { payload: AuditQueryRequest, success: Schema.Array(AuditEvent) }),
);
const asked: Array<{ readonly tag: string; readonly payload: unknown }> = [];
const record = <A>(tag: string, payload: unknown, answer: A) =>
  Effect.sync(() => {
    asked.push({ tag, payload });
    return answer;
  });
const event = (actor: string, at: string) => ({
  id: at,
  actor,
  action: "secret.set",
  target: "secret:X",
  result: "ok",
  at,
});
const handlers = FakeGroup.toLayer({
  "project.list": () =>
    Effect.succeed([{ id: "proj-1", orgId: "org-1", name: "web", slug: "web" }]),
  "env.list": () =>
    Effect.succeed([
      { id: "env-1", projectId: "proj-1", name: "production", kind: "standard" as const },
    ]),
  "service.list": () =>
    Effect.succeed([
      {
        id: "svc-1",
        envId: "env-1",
        name: "api",
        port: 8080,
        replicas: 1,
        exposed: false,
        healthCheck: { path: "/", intervalSeconds: 5, timeoutSeconds: 2, threshold: 3 },
      },
    ]),
  "secret.set": (payload) =>
    record("secret.set", payload, {
      name: payload.name,
      scopeType: payload.scopeType,
      scopeId: payload.scopeId,
      version: 1,
    }),
  "secret.list": (payload) =>
    record("secret.list", payload, [
      { name: "API_KEY", scopeType: payload.scopeType, scopeId: payload.scopeId, version: 2 },
    ]),
  "secret.delete": (payload) => record("secret.delete", payload, undefined),
  "apiToken.create": (payload) =>
    record("apiToken.create", payload, {
      id: "tok-1",
      token: "scl_once",
      expiresAt: payload.expiresAt,
    }),
  "audit.query": () =>
    Effect.succeed([
      event("alice", "2026-11-29T01:00:00Z"),
      event("bob", "2026-11-29T01:01:00Z"),
      event("alice", "2026-11-29T01:02:00Z"),
    ]),
  "audit.export": () =>
    Effect.succeed([event("alice", "2026-11-29T01:00:00Z"), event("bob", "2026-11-29T01:01:00Z")]),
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
  dir = mkdtempSync(join(tmpdir(), "scalia-access-"));
  process.env.SCALIA_CONFIG_DIR = dir;
  await run(writeConfig({ panelUrl: url, panelToken: "token-1", orgId: "org-1" }));
});

test("a secret set with --service is scoped to that service; without it, to the organization", async () => {
  await run(panelClient.setSecret({ name: "API_KEY", value: "v", service: "web/production/api" }));
  await run(panelClient.setSecret({ name: "SHARED", value: "v" }));
  const scopes = asked.map((call) => Schema.decodeUnknownSync(SecretSetRequest)(call.payload));
  expect(scopes.map((s) => [s.scopeType, s.scopeId])).toEqual([
    ["service", "svc-1"],
    ["org", "org-1"],
  ]);
});

test("secret list shows names and versions, and delete sends the name in the same scope", async () => {
  const listed = await run(panelClient.listSecrets({ service: "web/production/api" }));
  expect(listed).toEqual([{ name: "API_KEY", version: 2 }]);
  await run(panelClient.deleteSecret({ name: "API_KEY", service: "web/production/api" }));
  const deleted = Schema.decodeUnknownSync(SecretDeleteRequest)(asked.at(-1)?.payload);
  expect([deleted.scopeType, deleted.scopeId, deleted.name]).toEqual([
    "service",
    "svc-1",
    "API_KEY",
  ]);
});

test("token create sends the role, the project scope and an expiry the given days ahead", async () => {
  const before = Date.now();
  const created = await run(
    panelClient.createToken({ name: "ci", role: "deployer", days: 7, project: "web" }),
  );
  expect(created).toEqual({ id: "tok-1", name: "ci", token: "scl_once" });
  const sent = Schema.decodeUnknownSync(ApiTokenCreateRequest)(asked[0]?.payload);
  expect([sent.role, sent.scopeType, sent.scopeId]).toEqual(["deployer", "project", "proj-1"]);
  const lifetime = new Date(sent.expiresAt).getTime() - before;
  expect(Math.round(lifetime / 86_400_000)).toBe(7);
});

test("token create refuses an unknown role or a lifetime out of range, before calling the panel", async () => {
  expect(
    (await refusal(panelClient.createToken({ name: "x", role: "root", days: 7 }))).fix,
  ).toContain("--role");
  expect(
    (await refusal(panelClient.createToken({ name: "x", role: "viewer", days: 400 }))).fix,
  ).toContain("--days");
  expect(asked).toEqual([]);
});

test("audit query filters by actor and applies the limit; export writes ndjson lines", async () => {
  const events = await run(panelClient.queryAudit({ limit: 1, actor: "alice" }));
  expect(events).toEqual([
    { at: "2026-11-29T01:00:00Z", actor: "alice", action: "secret.set", target: "secret:X" },
  ]);
  const exported = await run(panelClient.exportAudit({ format: "ndjson" }));
  expect(exported.content.split("\n").map((line) => JSON.parse(line).actor)).toEqual([
    "alice",
    "bob",
  ]);
  expect((await refusal(panelClient.exportAudit({ format: "csv" }))).fix).toContain("ndjson");
});
