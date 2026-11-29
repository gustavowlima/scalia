import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SealedSecrets } from "@/reconcile/boot";
import { bootRecovery, SecretsRestoreError } from "@/reconcile/boot";
import type { DesiredStateStore } from "@/reconcile/store";
import { createDesiredStateStore } from "@/reconcile/store";
import type { Executor, Replica } from "@/reconcile/types";

let dir = "";
let store: DesiredStateStore;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "scalia-boot-"));
  store = createDesiredStateStore(join(dir, "desired.json"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const replica = (id: string, image = "app:1"): Replica => ({ id, image });

// Records every call in order, secrets included, so the test can check the boot order.
const fakeRuntime = (initial: ReadonlyArray<Replica>, options: { failStart?: string } = {}) => {
  const running = new Map(initial.map((r) => [r.id, r]));
  const calls: string[] = [];
  const executor: Executor = {
    list: async () => [...running.values()],
    start: async (r) => {
      calls.push(`start ${r.id}`);
      if (r.id === options.failStart) throw new Error("image pull failed");
      running.set(r.id, r);
    },
    stop: async (r) => {
      calls.push(`stop ${r.id}`);
      running.delete(r.id);
    },
  };
  const sealed: SealedSecrets = {
    apply: async () => {
      calls.push("secrets");
    },
  };
  return { executor, sealed, calls };
};

test("boot applies the saved state: secrets first, then starts before stops", async () => {
  await store.save({ version: 3, replicas: [replica("web-2", "app:2")] });
  const { executor, sealed, calls } = fakeRuntime([replica("web-1", "app:1")]);
  const result = await bootRecovery(store, executor, sealed, 0);
  expect(calls).toEqual(["secrets", "start web-2", "stop web-1"]);
  expect(result).toEqual({
    ok: true,
    value: {
      kind: "applied",
      version: 3,
      steps: [
        { name: "sealed-secrets", status: "applied" },
        { name: "start web-2@app:2", status: "applied" },
        { name: "stop web-1@app:1", status: "applied" },
      ],
    },
  });
});

// Bug boot-secrets-no-state: the panel drives replicas through its event log, so no desired state is saved, and the sealed
// secrets must still come back at boot (the mounts live under /run). With no saved state no replica is started or stopped.
test("boot with no saved state restores the sealed secrets and starts or stops no replica", async () => {
  const { executor, sealed, calls } = fakeRuntime([replica("web-1")]);
  const result = await bootRecovery(store, executor, sealed, 0);
  expect(result).toEqual({
    ok: true,
    value: { kind: "no-saved-state", secrets: { name: "sealed-secrets", status: "applied" } },
  });
  expect(calls).toEqual(["secrets"]);
});

test("boot refuses a saved state older than the last applied version and acts on nothing", async () => {
  await store.save({ version: 4, replicas: [replica("web-9")] });
  const { executor, sealed, calls } = fakeRuntime([]);
  const result = await bootRecovery(store, executor, sealed, 5);
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.error.kind).toBe("stale");
    expect(result.error.cause).toContain("older than the last applied version 5");
  }
  expect(calls).toEqual([]);
});

test("a failed start is reported, the stop it guards is not attempted, and secrets still apply", async () => {
  await store.save({ version: 2, replicas: [replica("web-2", "app:2")] });
  const { executor, sealed, calls } = fakeRuntime([replica("web-1", "app:1")], {
    failStart: "web-2",
  });
  const result = await bootRecovery(store, executor, sealed, 0);
  expect(calls).toEqual(["secrets", "start web-2"]);
  expect(result.ok).toBe(true);
  if (result.ok && result.value.kind === "applied") {
    const [secrets, start, stop] = result.value.steps;
    expect(secrets?.status).toBe("applied");
    expect(start?.status).toBe("failed");
    expect(start?.cause).toContain("image pull failed");
    expect(stop).toEqual({ name: "stop web-1@app:1", status: "not-attempted" });
  } else {
    throw new Error("expected an applied report");
  }
});

test("a failing secret step is reported and the replicas are still converged", async () => {
  await store.save({ version: 2, replicas: [replica("web-2")] });
  const { executor, calls } = fakeRuntime([]);
  const sealed: SealedSecrets = {
    apply: async () => {
      throw new Error("sealed key missing");
    },
  };
  const result = await bootRecovery(store, executor, sealed, 0);
  expect(calls).toEqual(["start web-2"]);
  if (result.ok && result.value.kind === "applied") {
    expect(result.value.steps[0]).toMatchObject({ name: "sealed-secrets", status: "failed" });
    expect(result.value.steps[1]).toMatchObject({ status: "applied" });
  } else {
    throw new Error("expected an applied report");
  }
});

test("a sealed-secrets refusal is reported with the fix the restore gave, and the replicas still converge", async () => {
  await store.save({ version: 2, replicas: [replica("web-2")] });
  const { executor, calls } = fakeRuntime([]);
  const sealed: SealedSecrets = {
    apply: async () => {
      throw new SecretsRestoreError(
        "the sealed copy does not decode",
        "deliver the secrets again from the panel",
      );
    },
  };
  const result = await bootRecovery(store, executor, sealed, 0);
  expect(calls).toEqual(["start web-2"]);
  if (result.ok && result.value.kind === "applied") {
    expect(result.value.steps[0]).toEqual({
      name: "sealed-secrets",
      status: "failed",
      cause: "the sealed copy does not decode",
      fix: "deliver the secrets again from the panel",
    });
  } else {
    throw new Error("expected an applied report");
  }
});

test("a saved state that cannot be read is a refusal, not a crash: boot still returns", async () => {
  const broken: DesiredStateStore = {
    load: async () => {
      throw new Error("disk gone");
    },
    save: store.save,
  };
  const { executor, sealed, calls } = fakeRuntime([]);
  const result = await bootRecovery(broken, executor, sealed, 0);
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.error.kind).toBe("io");
    expect(result.error.cause).toContain("disk gone");
  }
  expect(calls).toEqual([]);
});
