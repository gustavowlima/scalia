import { expect, test } from "bun:test";
import { AgentLogsRpc } from "@scalia/contracts";
import { Effect, Layer } from "effect";
import { RpcTest } from "effect/rpc";
import { AgentHub, LOG_WINDOW_LINES } from "@/agent/hub";
import { skippedLines } from "@/agent/logs-batch";
import { agentHandlers, CertificateIssuer } from "@/agent/rpc";
import { MetricsStore, unconfiguredMetricsStore } from "@/observability/metrics-store";
import { createInMemoryStore, PanelStore } from "@/rpc/store";

// 002-web FR-023 (ADR-034), the panel's side of agent.logs: a VM pushes lines only for its own replicas, a resent batch
// does not store its lines twice on one connection, and the window holds the newest lines.

const REPLICA = "5f1c2a3e-7b8d-4e9f-8a0b-1c2d3e4f5a6b-0";
const OTHER = "other-0";

const lines = (count: number, from = 0) =>
  Array.from({ length: count }, (_, index) => ({
    at: `2026-11-28T12:00:${String(from + index).padStart(2, "0")}Z`,
    line: `line ${from + index}`,
  }));

// Runs `steps` as the VM `vmId`: its client of the agent's log RPC, served by the agent handlers, and the hub they write.
const asVm = <A>(
  vmId: string,
  steps: (
    client: {
      readonly "agent.logs": (payload: unknown) => Effect.Effect<void, { readonly cause: string }>;
    },
    hub: AgentHub["Service"],
  ) => Effect.Effect<A, unknown>,
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const hub = yield* AgentHub;
        const client = yield* RpcTest.makeClient(AgentLogsRpc);
        return yield* steps(client as never, hub);
      }).pipe(Effect.orDie),
    ).pipe(
      Effect.provide(
        agentHandlers(vmId).pipe(
          Layer.provideMerge(AgentHub.layer),
          Layer.provideMerge(Layer.succeed(PanelStore, seeded)),
          Layer.provideMerge(Layer.succeed(MetricsStore, unconfiguredMetricsStore)),
          Layer.provideMerge(
            Layer.succeed(CertificateIssuer, { renew: () => Effect.die("unused") }),
          ),
        ),
      ),
    ),
  );

const seeded = createInMemoryStore();
await seeded.replicas.put({ id: REPLICA, vmId: "vm_1" });
await seeded.replicas.put({ id: OTHER, vmId: "vm_2" });

test("skippedLines counts the leading lines a connection already took", () => {
  expect(skippedLines(undefined, 1, 5)).toBe(0);
  expect(skippedLines(4, 1, 5)).toBe(3);
  expect(skippedLines(4, 1, 2)).toBe(2);
  expect(skippedLines(4, 4, 5)).toBe(0);
  expect(skippedLines(4, 9, 5)).toBe(0);
});

test("a resent batch is stored once on the connection, and only its new line is kept", async () => {
  const stored = await asVm("vm_1", (client, hub) =>
    Effect.gen(function* () {
      yield* client["agent.logs"]({ replicaId: REPLICA, fromSeq: 1, lines: lines(3) });
      // The reply to the first batch was lost: the agent sends lines 1..3 again, numbered 2..4.
      yield* client["agent.logs"]({ replicaId: REPLICA, fromSeq: 2, lines: lines(3, 1) });
      return (yield* hub.readLogs(REPLICA, {})).map((line) => line.line);
    }),
  );
  expect(stored).toEqual(["line 0", "line 1", "line 2", "line 3"]);
});

test("a VM is refused lines for a replica that is not on it, and nothing is stored", async () => {
  const outcome = await asVm("vm_1", (client, hub) =>
    Effect.gen(function* () {
      const refusal = yield* Effect.flip(
        client["agent.logs"]({ replicaId: OTHER, fromSeq: 1, lines: lines(1) }),
      );
      return { cause: refusal.cause, stored: yield* hub.readLogs(OTHER, {}) };
    }),
  );
  expect(outcome.cause).toContain("is not on VM vm_1");
  expect(outcome.stored).toEqual([]);
});

test("a batch that carries a dropped count stores one marker line before its lines", async () => {
  const stored = await asVm("vm_1", (client, hub) =>
    Effect.gen(function* () {
      yield* client["agent.logs"]({
        replicaId: REPLICA,
        fromSeq: 1,
        lines: lines(2),
        dropped: 500,
      });
      // The reply to that batch was lost: the resend carries the same count, and the marker is not stored again.
      yield* client["agent.logs"]({
        replicaId: REPLICA,
        fromSeq: 1,
        lines: lines(2),
        dropped: 500,
      });
      yield* client["agent.logs"]({ replicaId: REPLICA, fromSeq: 3, lines: lines(1, 2) });
      return (yield* hub.readLogs(REPLICA, {})).map((line) => line.line);
    }),
  );
  expect(stored.length).toBe(4);
  expect(stored[0]).toContain("500 log lines are missing before this point");
  expect(stored.slice(1)).toEqual(["line 0", "line 1", "line 2"]);
});

test("the panel numbers each replica's lines, and the numbers survive evictions", async () => {
  const after = await asVm("vm_1", (client, hub) =>
    Effect.gen(function* () {
      for (let call = 0; call < 11; call += 1)
        yield* client["agent.logs"]({
          replicaId: REPLICA,
          fromSeq: call * 100 + 1,
          lines: lines(100, call * 100),
        });
      return (yield* hub.readLogs(REPLICA, { afterSeq: 1000 })).map((line) => [
        line.seq,
        line.line,
      ]);
    }),
  );
  // 1,100 lines were pushed and 100 were evicted: the window holds 101..1100, and "after 1000" is 1001..1100.
  expect(after.length).toBe(100);
  expect(after[0]).toEqual([1001, "line 1000"]);
});

test("the panel keeps the newest 1,000 lines a replica pushed", async () => {
  const count = await asVm("vm_1", (client, hub) =>
    Effect.gen(function* () {
      for (let call = 0; call < 11; call += 1)
        yield* client["agent.logs"]({
          replicaId: REPLICA,
          fromSeq: call * 100 + 1,
          lines: lines(100, call * 100),
        });
      const window = yield* hub.readLogs(REPLICA, {});
      return { size: window.length, first: window[0]?.line, last: window[window.length - 1]?.line };
    }),
  );
  expect(count).toEqual({
    size: LOG_WINDOW_LINES,
    first: "line 100",
    last: "line 1099",
  });
});

test("a replica released and added again on one connection has every line stored once", async () => {
  const stored = await asVm("vm_1", (client, hub) =>
    Effect.gen(function* () {
      yield* client["agent.logs"]({ replicaId: REPLICA, fromSeq: 1, lines: lines(3) });
      // The agent released the replica once the panel held its lines, then added it again: its numbering goes on from 4.
      yield* client["agent.logs"]({ replicaId: REPLICA, fromSeq: 4, lines: lines(2, 3) });
      return (yield* hub.readLogs(REPLICA, {})).map((line) => line.line);
    }),
  );
  expect(stored).toEqual(["line 0", "line 1", "line 2", "line 3", "line 4"]);
});

test("a batch that carries a gap stores a marker that states no number", async () => {
  const stored = await asVm("vm_1", (client, hub) =>
    Effect.gen(function* () {
      yield* client["agent.logs"]({
        replicaId: REPLICA,
        fromSeq: 1,
        lines: lines(2),
        missed: true,
      });
      return (yield* hub.readLogs(REPLICA, {})).map((line) => line.line);
    }),
  );
  expect(stored.length).toBe(3);
  expect(stored[0]).toContain("some log lines were missed; the exact number is unknown");
  expect(stored[0]).not.toMatch(/\d/);
  expect(stored.slice(1)).toEqual(["line 0", "line 1"]);
});

// A window the agent sends again on a new connection (so a restarted panel gets its window back) keeps the lines the panel already
// holds once, and an agent that restarted (a new session, numbers from 1) is stored whole.
test("a window sent again in the same agent session stores only what is new, and a new session stores all @002-web @logs-resend", async () => {
  const stored = await asVm("vm_1", (client, hub) =>
    Effect.gen(function* () {
      yield* client["agent.logs"]({
        replicaId: REPLICA,
        fromSeq: 1,
        lines: lines(3),
        session: "s1",
      });
      yield* client["agent.logs"]({
        replicaId: REPLICA,
        fromSeq: 1,
        lines: lines(5),
        session: "s1",
      });
      const sameSession = (yield* hub.readLogs(REPLICA, {})).map((line) => line.line);
      yield* client["agent.logs"]({
        replicaId: REPLICA,
        fromSeq: 1,
        lines: lines(2, 10),
        session: "s2",
      });
      const all = (yield* hub.readLogs(REPLICA, {})).map((line) => line.line);
      return { sameSession, all };
    }),
  );
  expect(stored.sameSession).toEqual(["line 0", "line 1", "line 2", "line 3", "line 4"]);
  expect(stored.all).toEqual([...stored.sameSession, "line 10", "line 11"]);
});
