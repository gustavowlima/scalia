import { expect, test } from "bun:test";
import { Effect } from "effect";
import { platformFromRecords, ReplicaUnits, type UnitInput } from "@/deploy/replica-start";
import { pairBridgeName } from "@/network/pair-bridge";
import type { ReleaseRecord, ServiceRecord } from "@/rpc/store";

// spec 003: a replica's unit is built from the recorded platform values (FR-007), and a replica whose values are missing is
// refused before any unit is produced, with every missing value named (FR-006, FR-008).

const DIGEST = `sha256:${"e".repeat(64)}`;

const recordedService: ServiceRecord = {
  id: "svc_api",
  scope: { scopeType: "project", scopeId: "prj_web" },
  envId: "env_prod",
  name: "api",
  port: 8080,
  replicas: 1,
  exposed: false,
  healthCheck: { path: "/health", intervalSeconds: 10, timeoutSeconds: 2, threshold: 3 },
  command: ["node", "server.js"],
  runUser: 10001,
  pidsLimit: 256,
};
const recordedRelease: ReleaseRecord = {
  id: "rel_1",
  serviceId: "svc_api",
  number: 1,
  imageDigest: DIGEST,
  status: "pending",
  imageRepository: "registry.example/api",
};

const input = (service: ServiceRecord, release: ReleaseRecord): UnitInput => ({
  replicaId: "rel1-0",
  ip: "10.20.0.5",
  imageDigest: DIGEST,
  memoryMb: 256,
  cpuMillicores: 250,
  service,
  release,
});

const render = (unit: UnitInput) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const units = yield* ReplicaUnits;
      return yield* units.render(unit);
    }).pipe(Effect.provide(ReplicaUnits.from(platformFromRecords))),
  );

const refusal = (unit: UnitInput) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const units = yield* ReplicaUnits;
      return yield* units.render(unit).pipe(Effect.flip);
    }).pipe(Effect.provide(ReplicaUnits.from(platformFromRecords))),
  );

test("a complete service and release render a unit with their recorded values and the pair's network", async () => {
  const unit = await render(input(recordedService, recordedRelease));
  expect(unit).toContain(`registry.example/api@${DIGEST}`);
  expect(unit).toContain(pairBridgeName("env_prod"));
  expect(unit).toContain("10001");
  expect(unit).toContain("256");
  expect(unit).toContain("node");
  expect(unit).toContain("server.js");
});

test("a service with no values is refused before any unit is produced, naming each missing value", async () => {
  // Built without the three keys: under exactOptionalPropertyTypes an absent field is not the same as an undefined one.
  const bare: ServiceRecord = {
    id: recordedService.id,
    scope: recordedService.scope,
    envId: "env_prod",
    name: "api",
    port: 8080,
    replicas: 1,
    exposed: false,
    healthCheck: { path: "/health", intervalSeconds: 10, timeoutSeconds: 2, threshold: 3 },
  };
  const error = await refusal(input(bare, recordedRelease));
  expect(error.cause).toContain("command");
  expect(error.cause).toContain("run user");
  expect(error.cause).toContain("pids limit");
  expect(error.fix).toContain("service.update");
});

test("a release with no repository is refused, and its fix names the new release", async () => {
  const noRepo: ReleaseRecord = {
    id: recordedRelease.id,
    serviceId: recordedRelease.serviceId,
    number: recordedRelease.number,
    imageDigest: recordedRelease.imageDigest,
    status: recordedRelease.status,
  };
  const error = await refusal(input(recordedService, noRepo));
  expect(error.cause).toContain("image repository");
  expect(error.fix).toContain("new release");
});

test("the values a unit is built from are the records at the time of the call (FR-011)", async () => {
  const first = await render(input(recordedService, recordedRelease));
  const changed: ServiceRecord = { ...recordedService, runUser: 10002 };
  const second = await render(input(changed, recordedRelease));
  expect(first).toContain("10001");
  expect(second).toContain("10002");
});
