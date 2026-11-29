import { expect, test } from "bun:test";
import { Effect } from "effect";
import { resumeOpenDeploys } from "@/deploy/deploy-run";
import type { ReplicaDriver } from "@/deploy/driver";
import { createInMemoryStore } from "@/rpc/store";

// T044 (audit, 2026-11-29): a deploy the panel stopped in the middle stayed open forever. At panel start it runs on from its
// stored phase, and no finished step runs again.
const seed = async () => {
  const store = createInMemoryStore();
  await store.services.put({
    id: "svc_web",
    envId: "env_prod",
    scope: { scopeType: "project", scopeId: "prj_web" },
    replicas: 1,
  });
  await store.releases.put({
    id: "rel_1",
    serviceId: "svc_web",
    number: 1,
    imageDigest: `sha256:${"a".repeat(64)}`,
    status: "live",
  });
  await store.releases.put({
    id: "rel_2",
    serviceId: "svc_web",
    number: 2,
    imageDigest: `sha256:${"b".repeat(64)}`,
    status: "deploying",
  });
  return store;
};

const recordingDriver = () => {
  const calls: string[] = [];
  const ok = (name: string) => async () => {
    calls.push(name);
    return { ok: true as const };
  };
  const driver: ReplicaDriver = {
    scaleNew: ok("scaleNew"),
    awaitHealth: ok("awaitHealth"),
    shiftTraffic: ok("shiftTraffic"),
    rollback: ok("rollback"),
  };
  return { driver, calls };
};

test("a deploy stopped after scaleNew runs on from health_wait, and its release goes live", async () => {
  const store = await seed();
  await store.operations.put({
    id: "op1",
    kind: "deploy",
    targetId: "svc_web",
    phase: "health_wait",
    completedSteps: ["scaleNew"],
  });
  const { driver, calls } = recordingDriver();
  await Effect.runPromise(resumeOpenDeploys(store, driver));
  expect(calls).toEqual(["awaitHealth", "shiftTraffic"]);
  expect((await store.operations.get("op1"))?.phase).toBe("done");
  const releases = await store.releases.list("svc_web");
  expect(releases.find((r) => r.id === "rel_2")?.status).toBe("live");
  expect(releases.find((r) => r.id === "rel_1")?.status).toBe("superseded");
});

test("an open deploy whose release is no longer deploying is closed as rolled back, with the cause", async () => {
  const store = await seed();
  await store.releases.put({
    id: "rel_2",
    serviceId: "svc_web",
    number: 2,
    imageDigest: `sha256:${"b".repeat(64)}`,
    status: "failed",
  });
  await store.operations.put({
    id: "op2",
    kind: "deploy",
    targetId: "svc_web",
    phase: "scaling_new",
    completedSteps: [],
  });
  const { driver, calls } = recordingDriver();
  await Effect.runPromise(resumeOpenDeploys(store, driver));
  expect(calls).toEqual([]);
  const closed = await store.operations.get("op2");
  expect(closed?.phase).toBe("rolled_back");
  expect(closed?.error?.fix).toContain("new deploy");
});

test("finished operations are left alone", async () => {
  const store = await seed();
  await store.operations.put({
    id: "op3",
    kind: "deploy",
    targetId: "svc_web",
    phase: "done",
    completedSteps: ["scaleNew", "awaitHealth", "shiftTraffic"],
  });
  const { driver, calls } = recordingDriver();
  await Effect.runPromise(resumeOpenDeploys(store, driver));
  expect(calls).toEqual([]);
});
