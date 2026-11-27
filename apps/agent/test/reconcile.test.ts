import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bootRecovery, converge } from "@/reconcile/converge";
import { healthStatus } from "@/reconcile/health";
import { createDesiredStateStore } from "@/reconcile/store";
import type { Executor, Replica } from "@/reconcile/types";

let dir = "";
let path = "";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "scalia-reconcile-"));
  path = join(dir, "desired.json");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const replica = (id: string, image = "app:1"): Replica => ({ id, image });

// In-memory runtime: records every call in order and keeps the running set, so a second converge can see it.
const fakeExecutor = (initial: ReadonlyArray<Replica>) => {
  const running = new Map(initial.map((r) => [r.id, r]));
  const calls: string[] = [];
  const executor: Executor = {
    list: async () => [...running.values()],
    start: async (r) => {
      calls.push(`start ${r.id}`);
      running.set(r.id, r);
    },
    stop: async (r) => {
      calls.push(`stop ${r.id}`);
      running.delete(r.id);
    },
  };
  return { executor, calls, running };
};

test("save then load round-trips the desired state", async () => {
  const store = createDesiredStateStore(path);
  const desired = { version: 3, replicas: [replica("web-1"), replica("web-2")] };
  expect((await store.save(desired)).ok).toBe(true);
  const loaded = await store.load();
  expect(loaded).toEqual({ ok: true, value: desired });
});

test("saving an older version is refused and the stored state is kept", async () => {
  const store = createDesiredStateStore(path);
  await store.save({ version: 5, replicas: [replica("web-1")] });
  const older = await store.save({ version: 4, replicas: [replica("web-9")] });
  expect(older.ok).toBe(false);
  if (!older.ok) expect(older.error.kind).toBe("stale");
  const loaded = await store.load();
  expect(loaded.ok && loaded.value.version).toBe(5);
});

test("a corrupted stored file is reported and never silently replaced", async () => {
  await writeFile(path, "{not json");
  const store = createDesiredStateStore(path);
  const loaded = await store.load();
  expect(loaded.ok).toBe(false);
  if (!loaded.ok) {
    expect(loaded.error.kind).toBe("corrupt");
    expect(loaded.error.fix.length).toBeGreaterThan(0);
  }
  const saved = await store.save({ version: 1, replicas: [replica("web-1")] });
  expect(saved.ok).toBe(false);
  expect(await readFile(path, "utf8")).toBe("{not json");
});

test("converge starts the replacement before stopping the old replica", async () => {
  const { executor, calls } = fakeExecutor([replica("old")]);
  const result = await converge([replica("new")], [replica("old")], executor);
  expect(result.ok).toBe(true);
  expect(calls).toEqual(["start new", "stop old"]);
});

test("a second converge with matching actual state issues no actions", async () => {
  const { executor, calls } = fakeExecutor([replica("old")]);
  const desired = [replica("new")];
  await converge(desired, [replica("old")], executor);
  calls.length = 0;
  const again = await converge(desired, await executor.list(), executor);
  expect(again).toEqual({ ok: true, value: [] });
  expect(calls).toEqual([]);
});

test("bootRecovery with no stored state does nothing", async () => {
  const { executor, calls } = fakeExecutor([replica("stray")]);
  const outcome = await bootRecovery(createDesiredStateStore(path), executor);
  expect(outcome).toEqual({ ok: true, value: { kind: "no-state" } });
  expect(calls).toEqual([]);
});

test("bootRecovery with stored state converges the runtime to it", async () => {
  const store = createDesiredStateStore(path);
  await store.save({ version: 2, replicas: [replica("web-1")] });
  const { executor, calls, running } = fakeExecutor([]);
  const outcome = await bootRecovery(store, executor);
  expect(outcome.ok && outcome.value.kind).toBe("converged");
  expect(calls).toEqual(["start web-1"]);
  expect([...running.keys()]).toEqual(["web-1"]);
});

const samples = [
  { at: 100, ok: false },
  { at: 200, ok: true },
  { at: 300, ok: true },
  { at: 400, ok: true },
];

test("healthStatus is healthy when the last samples in the window are all ok", () => {
  expect(healthStatus(samples, { threshold: 3, windowMs: 1000 }, 500)).toBe("healthy");
});

test("healthStatus is unhealthy when the last samples in the window all failed", () => {
  const failing = [
    { at: 100, ok: true },
    { at: 200, ok: false },
    { at: 300, ok: false },
  ];
  expect(healthStatus(failing, { threshold: 2, windowMs: 1000 }, 400)).toBe("unhealthy");
});

test("healthStatus is unknown when the window holds too few or mixed samples", () => {
  // window of 150ms ending at 500 only holds the samples at 400
  expect(healthStatus(samples, { threshold: 3, windowMs: 150 }, 500)).toBe("unknown");
  // mixed: the last two samples disagree
  expect(healthStatus(samples, { threshold: 4, windowMs: 1000 }, 500)).toBe("unknown");
});
