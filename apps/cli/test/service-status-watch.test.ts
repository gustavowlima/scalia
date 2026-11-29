import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BunHttpServer, BunServices } from "@effect/platform-bun";
import {
  Environment,
  EnvListRequest,
  OperationEvent,
  OperationWatchRequest,
  Project,
  ProjectListRequest,
  Release,
  ReleaseListRequest,
  Service,
  ServiceCreateRequest,
  ServiceListRequest,
} from "@scalia/contracts";
import { Effect, type FileSystem, Layer, ManagedRuntime, type Path, Schema, Stream } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { Rpc, RpcGroup, RpcSerialization, RpcServer } from "effect/rpc";
import { writeConfig } from "@/config";
import { panelClient } from "@/rpc-client";

// T045: service create with its settings, status of an environment, and the phases of a rollout followed with operation.watch.
// The fake panel serves the real contract schemas, operation.watch as a stream over HTTP.
const FakeGroup = RpcGroup.make(
  Rpc.make("project.list", { payload: ProjectListRequest, success: Schema.Array(Project) }),
  Rpc.make("env.list", { payload: EnvListRequest, success: Schema.Array(Environment) }),
  Rpc.make("service.list", { payload: ServiceListRequest, success: Schema.Array(Service) }),
  Rpc.make("service.create", {
    payload: ServiceCreateRequest,
    success: Schema.Struct({ ...Service.fields, resourceClass: Schema.String }),
  }),
  Rpc.make("release.list", { payload: ReleaseListRequest, success: Schema.Array(Release) }),
  Rpc.make("operation.watch", {
    payload: OperationWatchRequest,
    success: OperationEvent,
    stream: true,
  }),
);

const asked: Array<{ readonly tag: string; readonly payload: unknown }> = [];
const service = (id: string, name: string) => ({
  id,
  envId: "env-1",
  name,
  port: 8080,
  replicas: 2,
  exposed: true,
  healthCheck: { path: "/healthz", intervalSeconds: 10, timeoutSeconds: 2, threshold: 3 },
});
const release = (serviceId: string, number: number, status: string) => ({
  id: `${serviceId}-r${number}`,
  serviceId,
  number,
  imageDigest: `sha256:${"a".repeat(64)}`,
  status,
});

const handlers = FakeGroup.toLayer({
  "project.list": () =>
    Effect.succeed([{ id: "proj-1", orgId: "org-1", name: "web", slug: "web" }]),
  "env.list": () =>
    Effect.succeed([
      { id: "env-1", projectId: "proj-1", name: "production", kind: "standard" as const },
    ]),
  "service.list": () => Effect.succeed([service("svc-1", "api"), service("svc-2", "worker")]),
  "service.create": (payload) =>
    Effect.sync(() => {
      asked.push({ tag: "service.create", payload });
      return {
        ...service("svc-3", payload.name),
        port: payload.port,
        replicas: payload.replicas,
        resourceClass: payload.resourceClass ?? "small",
      };
    }),
  "release.list": (payload) =>
    Effect.succeed(
      payload.serviceId === "svc-1"
        ? [release("svc-1", 1, "superseded"), release("svc-1", 2, "live")]
        : [release("svc-2", 1, "failed")],
    ),
  "operation.watch": (payload) =>
    Stream.fromIterable(
      ["scaling_new", "health_wait", "shifting_traffic", "done"].map((phase) => ({
        operationId: payload.operationId,
        phase,
        step: phase,
      })),
    ),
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

const run = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
  Effect.runPromise(effect.pipe(Effect.provide(BunServices.layer)));

let dir = "";
let url = "";
beforeAll(async () => {
  const server = await runtime.runPromise(HttpServer.HttpServer);
  if (server.address._tag === "UnixPathAddress")
    throw new Error("The fake panel must listen on TCP.");
  url = `http://127.0.0.1:${server.address.port}`;
});
afterAll(async () => {
  await runtime.dispose();
  Reflect.deleteProperty(process.env, "SCALIA_CONFIG_DIR");
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  asked.length = 0;
  dir = mkdtempSync(join(tmpdir(), "scalia-status-"));
  process.env.SCALIA_CONFIG_DIR = dir;
  await run(writeConfig({ panelUrl: url, panelToken: "token-1", orgId: "org-1" }));
});

test("service create sends the port, replicas, exposure, health check and class to the environment", async () => {
  const created = await run(
    panelClient.createService({
      project: "web",
      environment: "production",
      name: "queue",
      port: 9000,
      replicas: 3,
      exposed: false,
      healthCheck: { path: "/ready", intervalSeconds: 5, timeoutSeconds: 1, threshold: 2 },
      resourceClass: "medium",
    }),
  );
  expect(created).toEqual({
    name: "queue",
    project: "web",
    environment: "production",
    image: null,
    replicas: 3,
    port: 9000,
  });
  expect(asked[0]?.payload).toMatchObject({
    envId: "env-1",
    name: "queue",
    port: 9000,
    replicas: 3,
    exposed: false,
    healthCheck: { path: "/ready", intervalSeconds: 5, timeoutSeconds: 1, threshold: 2 },
    resourceClass: "medium",
  });
});

test("status lists each service of the environment with its live release, or its newest when none is live", async () => {
  expect(await run(panelClient.status({ env: "web/production" }))).toEqual([
    { name: "api", status: "live", release: 2 },
    { name: "worker", status: "failed", release: 1 },
  ]);
});

test("status refuses a reference that is not <project>/<environment>", async () => {
  const error = await run(Effect.flip(panelClient.status({ env: "web" })));
  expect(error.fix).toContain("<project>/<environment>");
});

test("following an operation reports each phase in order and answers with the last", async () => {
  const seen: string[] = [];
  const last = await run(
    panelClient.followOperation({
      operationId: "op-1",
      onPhase: (phase) => Effect.sync(() => seen.push(phase)),
    }),
  );
  expect(seen).toEqual(["scaling_new", "health_wait", "shifting_traffic", "done"]);
  expect(last).toBe("done");
});

// Spec 003 through the CLI: the platform values a replica needs travel with service create.
test("service create sends the command, run user and task limit when given", async () => {
  await run(
    panelClient.createService({
      project: "web",
      environment: "production",
      name: "static",
      port: 8080,
      replicas: 1,
      exposed: true,
      healthCheck: { path: "/healthz", intervalSeconds: 5, timeoutSeconds: 2, threshold: 3 },
      resourceClass: "nano",
      command: ["httpd", "-f", "-p", "8080", "-h", "/www"],
      runUser: 10000,
      pidsLimit: 256,
    }),
  );
  expect(asked[0]?.payload).toMatchObject({
    command: ["httpd", "-f", "-p", "8080", "-h", "/www"],
    runUser: 10000,
    pidsLimit: 256,
  });
});
