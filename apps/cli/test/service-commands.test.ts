import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BunHttpServer, BunServices } from "@effect/platform-bun";
import {
  DeployStartRequest,
  Domain,
  DomainAddRequest,
  DomainListRequest,
  DomainVerifyRequest,
  Environment,
  EnvListRequest,
  LogLine,
  LogsQueryRequest,
  MetricPoint,
  MetricsQueryRequest,
  Operation,
  Project,
  ProjectListRequest,
  Release,
  ReleaseListRequest,
  Service,
  ServiceListRequest,
} from "@scalia/contracts";
import { Effect, type FileSystem, Layer, ManagedRuntime, type Path, Schema, Stream } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { Rpc, RpcGroup, RpcSerialization, RpcServer } from "effect/rpc";
import type { PlatError } from "@/client";
import { writeConfig } from "@/config";
import { panelClient } from "@/rpc-client";

// T045, T080, T085: the CLI turns <project>/<environment>/<service> into the service id and calls the panel's procedures.
// The fake panel serves them with the real contract schemas and records what it was asked.
const DIGEST = `sha256:${"a".repeat(64)}`;
const FakeGroup = RpcGroup.make(
  Rpc.make("project.list", { payload: ProjectListRequest, success: Schema.Array(Project) }),
  Rpc.make("env.list", { payload: EnvListRequest, success: Schema.Array(Environment) }),
  Rpc.make("service.list", { payload: ServiceListRequest, success: Schema.Array(Service) }),
  Rpc.make("release.list", { payload: ReleaseListRequest, success: Schema.Array(Release) }),
  Rpc.make("deploy.start", { payload: DeployStartRequest, success: Operation }),
  Rpc.make("domain.add", { payload: DomainAddRequest, success: Domain }),
  Rpc.make("domain.list", { payload: DomainListRequest, success: Schema.Array(Domain) }),
  Rpc.make("domain.verify", { payload: DomainVerifyRequest, success: Domain }),
  Rpc.make("logs.query", { payload: LogsQueryRequest, success: Schema.Array(LogLine) }),
  Rpc.make("metrics.query", { payload: MetricsQueryRequest, success: Schema.Array(MetricPoint) }),
);

const asked: Array<{ readonly tag: string; readonly payload: unknown }> = [];
const record = <A>(tag: string, payload: unknown, answer: A) =>
  Effect.sync(() => {
    asked.push({ tag, payload });
    return answer;
  });
const domain = (status: string) => ({
  id: "dom-1",
  serviceId: "svc-1",
  host: "app.example.com",
  kind: "custom" as const,
  status,
  expectedTxt: "scalia-verify=abc",
  certExpiresAt: null,
});

const handlers = FakeGroup.toLayer({
  "project.list": () =>
    Effect.succeed([{ id: "proj-1", orgId: "org-1", name: "web", slug: "web" }]),
  "env.list": () =>
    Effect.succeed([
      { id: "env-1", projectId: "proj-1", name: "production", kind: "standard" as const },
    ]),
  "service.list": (payload) =>
    record("service.list", payload, [
      {
        id: "svc-1",
        envId: "env-1",
        name: "api",
        port: 8080,
        replicas: 2,
        exposed: true,
        healthCheck: { path: "/healthz", intervalSeconds: 5, timeoutSeconds: 2, threshold: 3 },
      },
    ]),
  "release.list": () =>
    Effect.succeed([
      {
        id: "rel-1",
        serviceId: "svc-1",
        number: 1,
        imageDigest: DIGEST,
        status: "superseded",
        repository: "reg/app",
      },
      {
        id: "rel-2",
        serviceId: "svc-1",
        number: 2,
        imageDigest: DIGEST,
        status: "live",
        repository: "reg/app",
      },
    ]),
  "deploy.start": (payload) =>
    record("deploy.start", payload, {
      id: "op-1",
      kind: "deploy" as const,
      targetId: "svc-1",
      phase: "done",
    }),
  // The real panel answers expectedTxt as the whole record line (domain-procedures.ts); line.example.com gets that form.
  "domain.add": (payload) =>
    record(
      "domain.add",
      payload,
      payload.host === "line.example.com"
        ? {
            ...domain("pending_verification"),
            host: payload.host,
            expectedTxt: "_scalia-verify.line.example.com TXT scalia-verify=xyz",
          }
        : domain("pending_verification"),
    ),
  "domain.list": () => Effect.succeed([domain("active")]),
  "domain.verify": (payload) => record("domain.verify", payload, domain("verified")),
  "logs.query": () =>
    Effect.succeed([
      {
        serviceId: "svc-1",
        releaseNumber: 2,
        replicaId: "rel-2-0",
        at: "2026-11-29T01:00:00Z",
        line: "ready",
        seq: 1,
      },
    ]),
  "metrics.query": (payload) =>
    record("metrics.query", payload, [
      { at: "2026-11-29T01:00:00.000Z", value: 0.25, replica: "rel-2-0" },
      { at: "2026-11-29T01:00:15.000Z", value: 0.5, replica: "rel-2-0" },
      { at: "2026-11-29T01:00:15.000Z", value: 0.25, replica: "rel-2-1" },
    ]),
});
const fakePanel = HttpRouter.serve(
  RpcServer.layerHttp({ group: FakeGroup, path: "/rpc", protocol: "http" }).pipe(
    Layer.provide(handlers),
    Layer.provide(RpcSerialization.layerJson),
  ),
  { disableLogger: true },
).pipe(Layer.provideMerge(BunHttpServer.layer({ port: 0 })));
const runtime = ManagedRuntime.make(fakePanel);

type FilesEffect<A, E> = Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>;
const run = <A, E>(effect: FilesEffect<A, E>) =>
  Effect.runPromise(effect.pipe(Effect.provide(BunServices.layer)));
const refusal = <A>(effect: FilesEffect<A, PlatError>) => run(Effect.flip(effect));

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
  dir = mkdtempSync(join(tmpdir(), "scalia-service-"));
  process.env.SCALIA_CONFIG_DIR = dir;
  await run(writeConfig({ panelUrl: url, panelToken: "token-1", orgId: "org-1" }));
});

test("a service reference resolves through project, environment and service list", async () => {
  const service = await run(panelClient.getService({ name: "web/production/api" }));
  expect(service).toEqual({
    name: "api",
    project: "web",
    environment: "production",
    image: `reg/app@${DIGEST}`,
    replicas: 2,
    port: 8080,
  });
  expect(asked).toContainEqual({ tag: "service.list", payload: { envId: "env-1" } });
});

test("a reference that is not project/environment/service is refused with the expected form", async () => {
  const error = await refusal(panelClient.getService({ name: "api" }));
  expect(error.fix).toContain("<project>/<environment>/<service>");
  expect(asked).toEqual([]);
});

test("deploy sends the digest and repository apart, with an idempotency key, and reports the newest release", async () => {
  const deployment = await run(
    panelClient.deploy({ service: "web/production/api", image: `reg/app@${DIGEST}` }),
  );
  expect(deployment).toEqual({
    service: "web/production/api",
    release: 2,
    phases: [{ name: "deploy", status: "done" }],
    // T045: the operation the CLI follows with operation.watch (scalia deploy waits for its phases).
    operationId: "op-1",
  });
  const sent = Schema.decodeUnknownSync(DeployStartRequest)(
    asked.find((call) => call.tag === "deploy.start")?.payload,
  );
  expect(sent.serviceId).toBe("svc-1");
  expect(sent.imageDigest).toBe(DIGEST);
  expect(sent.repository).toBe("reg/app");
  expect(sent.idempotencyKey?.length ?? 0).toBeGreaterThan(0);
});

test("deploy refuses an image named by tag, before anything is sent to deploy", async () => {
  const error = await refusal(
    panelClient.deploy({ service: "web/production/api", image: "reg/app:latest" }),
  );
  expect(error.fix).toContain("@sha256:");
  expect(asked.some((call) => call.tag === "deploy.start")).toBe(false);
});

test("releases are listed newest first with their pinned image", async () => {
  const releases = await run(panelClient.listReleases({ service: "web/production/api" }));
  expect(releases.map((r) => [r.release, r.status, r.image])).toEqual([
    [2, "live", `reg/app@${DIGEST}`],
    [1, "superseded", `reg/app@${DIGEST}`],
  ]);
});

test("domain add shows the TXT record name and value; status and verify read the panel's state", async () => {
  const added = await run(
    panelClient.addDomain({ domain: "app.example.com", service: "web/production/api" }),
  );
  expect(added.txt).toEqual({ name: "_scalia-verify.app.example.com", value: "scalia-verify=abc" });
  const status = await run(
    panelClient.domainStatus({ domain: "app.example.com", service: "web/production/api" }),
  );
  expect(status).toEqual({ domain: "app.example.com", certificate: "active", expiresAt: null });
  const verified = await run(
    panelClient.verifyDomain({ domain: "app.example.com", service: "web/production/api" }),
  );
  expect(verified.certificate).toBe("verified");
});

test("logs print one line per panel line, with time and replica", async () => {
  const lines = await run(
    Stream.runCollect(panelClient.streamLogs({ service: "web/production/api", follow: false })),
  );
  expect([...lines]).toEqual(["2026-11-29T01:00:00Z rel-2-0 ready"]);
});

test("metrics print the latest value of each series, summed over the replicas", async () => {
  const metrics = await run(panelClient.metrics({ service: "web/production/api" }));
  expect(metrics[0]).toEqual({ name: "cpu", value: 0.75, unit: "cores" });
  expect(metrics.map((m) => m.name)).toEqual(["cpu", "memory", "restarts"]);
});

// Bug domain-txt-value: the panel's expectedTxt is the whole record line ("<name> TXT <value>"), and the CLI printed it as the
// value, so the operator was told to create a TXT record whose value held its own name.
test("domain add shows only the TXT value when the panel answers the whole record line", async () => {
  const added = await run(
    panelClient.addDomain({ domain: "line.example.com", service: "web/production/api" }),
  );
  expect(added.txt).toEqual({
    name: "_scalia-verify.line.example.com",
    value: "scalia-verify=xyz",
  });
});
