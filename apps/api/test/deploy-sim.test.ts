import { expect, test } from "bun:test";
import type { Cluster } from "@scalia/testkit";
import { createCluster } from "@scalia/testkit";
import { Effect } from "effect";
import { resumeOpenDeploys } from "@/deploy/deploy-run";
import type { ReplicaDriver } from "@/deploy/driver";
import { createInMemoryStore } from "@/rpc/store";

// T046: the deploy engine against the in-memory cluster simulator (packages/testkit). The driver below moves replicas on the
// simulated VM the way the real driver does on a VM: scaleNew adds the new release next to the old one, awaitHealth reads the
// new release's health, shiftTraffic leaves only the new release, and rollback leaves only the old one.
const OLD = { releaseId: "rel_1", image: `sha256:${"a".repeat(64)}` };
const NEW = { releaseId: "rel_2", image: `sha256:${"b".repeat(64)}` };
const VM = "vm-1";

const simulatedDriver = (cluster: Cluster, healthy: boolean, startVersion = 1) => {
  let version = startVersion;
  const calls: string[] = [];
  const apply = (releases: ReadonlyArray<{ releaseId: string; image: string }>) => {
    version += 1;
    cluster.applyDesired(VM, {
      version,
      replicas: releases.map((release) => ({ ...release, count: 2 })),
    });
  };
  const driver: ReplicaDriver = {
    scaleNew: async () => {
      calls.push("scaleNew");
      apply([OLD, NEW]);
      return { ok: true };
    },
    awaitHealth: async () => {
      calls.push("awaitHealth");
      return healthy
        ? { ok: true }
        : {
            ok: false,
            cause: "the new replicas did not pass /healthz",
            fix: "Read the replica logs",
          };
    },
    shiftTraffic: async () => {
      calls.push("shiftTraffic");
      apply([NEW]);
      return { ok: true };
    },
    rollback: async () => {
      calls.push("rollback");
      apply([OLD]);
      return { ok: true };
    },
  };
  return { driver, calls };
};

const seed = async (phase: "pending" | "health_wait", completed: ReadonlyArray<"scaleNew">) => {
  const store = createInMemoryStore();
  await store.services.put({
    id: "svc_web",
    envId: "env_prod",
    scope: { scopeType: "project", scopeId: "prj_web" },
    replicas: 2,
  });
  await store.releases.put({
    id: "rel_1",
    serviceId: "svc_web",
    number: 1,
    imageDigest: OLD.image,
    status: "live",
  });
  await store.releases.put({
    id: "rel_2",
    serviceId: "svc_web",
    number: 2,
    imageDigest: NEW.image,
    status: "deploying",
  });
  await store.operations.put({
    id: "op1",
    kind: "deploy",
    targetId: "svc_web",
    phase,
    completedSteps: [...completed],
  });
  return store;
};

const clusterWithOld = () => {
  const cluster = createCluster({ now: () => 0 });
  cluster.addVm({ id: VM, roles: ["worker"], kvm: false, memMb: 4096, cpu: 4 });
  cluster.applyDesired(VM, { version: 1, replicas: [{ ...OLD, count: 2 }] });
  return cluster;
};

const imagesOn = (cluster: Cluster) => [
  ...new Set(cluster.reportActual(VM).map((replica) => replica.releaseId)),
];

test("a release that fails its health check is rolled back: the previous release keeps all its replicas and stays live", async () => {
  const cluster = clusterWithOld();
  const store = await seed("pending", []);
  const { driver, calls } = simulatedDriver(cluster, false);
  await Effect.runPromise(resumeOpenDeploys(store, driver));
  expect(calls).toEqual(["scaleNew", "awaitHealth", "rollback"]);
  expect(imagesOn(cluster)).toEqual(["rel_1"]);
  expect(cluster.reportActual(VM)).toHaveLength(2);
  const releases = await store.releases.list("svc_web");
  expect(releases.find((r) => r.id === "rel_1")?.status).toBe("live");
  expect(releases.find((r) => r.id === "rel_2")?.status).toBe("failed");
  expect((await store.operations.get("op1"))?.phase).toBe("rolled_back");
});

test("a panel restart in the middle resumes without scaling the new release again", async () => {
  // The first panel ran scaleNew (both releases on the VM) and stopped before the health check.
  const cluster = clusterWithOld();
  cluster.applyDesired(VM, {
    version: 2,
    replicas: [
      { ...OLD, count: 2 },
      { ...NEW, count: 2 },
    ],
  });
  const store = await seed("health_wait", ["scaleNew"]);
  // The second panel's desired-state versions start after the first panel's (version 2).
  const { driver, calls } = simulatedDriver(cluster, true, 2);
  await Effect.runPromise(
    resumeOpenDeploys(store, {
      ...driver,
      scaleNew: async () => ({ ok: false, cause: "ran twice", fix: "" }),
    }),
  );
  expect(calls).toEqual(["awaitHealth", "shiftTraffic"]);
  expect(imagesOn(cluster)).toEqual(["rel_2"]);
  expect(cluster.reportActual(VM)).toHaveLength(2);
  expect((await store.releases.list("svc_web")).find((r) => r.id === "rel_2")?.status).toBe("live");
});
