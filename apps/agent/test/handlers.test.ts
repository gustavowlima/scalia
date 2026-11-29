// The sync handlers (T028): desired state is stored and converged, address sets reach the DNS store, and a refused
// operation is answered and logged with its secrets redacted.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { addressSetStore } from "@/net/dns";
import { type LogLevel, makeSyncHandlers } from "@/net/handlers";
import { createDesiredStateStore } from "@/reconcile/store";
import type { Executor, Replica } from "@/reconcile/types";
import { fakeLink } from "./support/fake-link";

let dir = "";
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "scalia-handlers-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

// A fake executor that records each start and stop and keeps the running set in memory.
const fakeExecutor = (initial: ReadonlyArray<Replica> = []) => {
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
  return { executor, calls };
};

// The handlers take the exec link; a fake one records each operation and answers what the test gives it.
const setup = (link = fakeLink().link, initial: ReadonlyArray<Replica> = []) => {
  const store = createDesiredStateStore(join(dir, "desired.json"));
  const exec = fakeExecutor(initial);
  const addressSets = addressSetStore();
  const lines: Array<[LogLevel, string]> = [];
  const say = (level: LogLevel, text: string) =>
    Effect.sync(() => {
      lines.push([level, text]);
    });
  const handlers = Effect.runPromise(
    makeSyncHandlers({ store, executor: exec.executor, link, addressSets, say }),
  );
  return { handlers, exec, addressSets, lines, store };
};

test("a desired state is stored, then converged: the new replica starts, the old one stops", async () => {
  const env = setup(undefined, [{ id: "web-1", image: "app:1" }]);
  const set = await env.handlers;
  await Effect.runPromise(set.desired({ version: 1, replicas: [{ id: "web-2", image: "app:2" }] }));
  expect(env.exec.calls).toEqual(["start web-2", "stop web-1"]);
  const saved = await env.store.load();
  expect(saved.ok && saved.value.version).toBe(1);
  expect(env.lines.some(([level, text]) => level === "info" && text.includes("converged"))).toBe(
    true,
  );
});

test("a stale desired state is not applied: it is logged, and nothing starts", async () => {
  const env = setup();
  const set = await env.handlers;
  await Effect.runPromise(set.desired({ version: 2, replicas: [] }));
  await Effect.runPromise(set.desired({ version: 1, replicas: [{ id: "web-1", image: "app:1" }] }));
  expect(env.exec.calls).toEqual([]);
  expect(
    env.lines.some(([level, text]) => level === "warn" && text.includes("was not applied")),
  ).toBe(true);
});

test("an address set replaces the DNS store's sets", async () => {
  const env = setup();
  const set = await env.handlers;
  await Effect.runPromise(
    set.addressSets({ "shop.prod": [{ service: "web", ip: "10.96.1.5", healthy: true }] }),
  );
  expect(env.addressSets.current()).toEqual({
    "shop.prod": [{ service: "web", ip: "10.96.1.5", healthy: true }],
  });
});

// The redaction of a refusal happens in agent-exec, before it is sent (exec-link.test.ts): the handler logs what it gets.
test("a refused operation is returned with its cause and logged", async () => {
  const env = setup(
    fakeLink({
      refuse: {
        "service.start web-1": {
          cause: "systemctl exited 1: unit failed",
          fix: "read the journal",
        },
      },
    }).link,
  );
  const set = await env.handlers;
  const outcome = await Effect.runPromise(set.operation({ op: "service.start", unit: "web-1" }));
  expect(outcome).toEqual({ ok: false, cause: "systemctl exited 1: unit failed" });
  const logged = env.lines.map(([, text]) => text).join("\n");
  expect(logged).toContain(
    "service.start refused: systemctl exited 1: unit failed. Fix: read the journal",
  );
});

test("an applied operation is answered ok and logged", async () => {
  const fake = fakeLink();
  const env = setup(fake.link);
  const set = await env.handlers;
  expect(await Effect.runPromise(set.operation({ op: "service.start", unit: "web-1" }))).toEqual({
    ok: true,
  });
  expect(fake.operations).toEqual([{ op: "service.start", unit: "web-1" }]);
  expect(env.lines.some(([, text]) => text === "operation service.start applied")).toBe(true);
});
