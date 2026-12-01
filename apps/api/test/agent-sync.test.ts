import { expect, test } from "bun:test";
import { BunHttpServer } from "@effect/platform-bun";
import type { RestoreOperation } from "@scalia/contracts";
import { Effect, Fiber, Layer, Option, Stream } from "effect";
import { HttpRouter } from "effect/http";
import { RpcSerialization } from "effect/rpc";
import { AgentHub } from "@/agent/hub";
import { agentSyncRoute } from "@/agent/route";
import { CertificateIssuer, vmIdFromSubject } from "@/agent/rpc";
import { makeAgentTransport } from "@/agent/transport";
import { BackupFactsRows, unconfiguredBackupFactsRows } from "@/databases/backup-facts-rows";
import { MetricsStore, unconfiguredMetricsStore } from "@/observability/metrics-store";
import { createInMemoryStore, PanelStore } from "@/rpc/store";

const run = <A, E>(program: Effect.Effect<A, E, AgentHub>) =>
  Effect.runPromise(program.pipe(Effect.provide(AgentHub.layer)));

const pause = Effect.sleep("20 millis");
const start: RestoreOperation = {
  op: "pitr.check",
  instance: "0f8fad5b-d9cb-469f-a165-8c45a5c3b9b1",
};

test("events are numbered from 1, follow from a cursor, and leave the log when acknowledged", async () => {
  const seen = await run(
    Effect.gen(function* () {
      const hub = yield* AgentHub;
      yield* hub.publish("vm-1", {
        kind: "operation",
        operationId: "0f8fad5b-d9cb-469f-a165-8c45a5c3b9b1",
        operation: start,
      });
      yield* hub.publish("vm-1", { kind: "address-sets", sets: {} });
      yield* hub.ack("vm-1", 1);
      const follower = yield* Stream.runCollect(hub.follow("vm-1", 2).pipe(Stream.take(1))).pipe(
        Effect.forkChild,
      );
      yield* pause;
      yield* hub.publish("vm-1", { kind: "desired", version: 1, replicas: [] });
      const first = yield* Fiber.join(follower);
      return [...first].map((event) => event.seq);
    }),
  );
  expect(seen).toEqual([2]);
});

test("a cursor the panel already dropped is refused, not silently skipped", async () => {
  const outcome = await run(
    Effect.gen(function* () {
      const hub = yield* AgentHub;
      yield* hub.publish("vm-1", { kind: "desired", version: 1, replicas: [] });
      yield* hub.ack("vm-1", 1);
      return yield* Stream.runCollect(hub.follow("vm-1", 1)).pipe(Effect.result);
    }),
  );
  expect(outcome._tag).toBe("Failure");
});

test("an operation completes with the agent's reported result, and a second report is ignored", async () => {
  const reply = await run(
    Effect.gen(function* () {
      const hub = yield* AgentHub;
      const send = yield* makeAgentTransport("vm-1");
      const asked = yield* Effect.forkChild(send(start));
      yield* pause;
      const [event] = yield* Stream.runCollect(hub.follow("vm-1", 1).pipe(Stream.take(1)));
      expect(event?.event.kind).toBe("operation");
      const operationId = event?.event.kind === "operation" ? event.event.operationId : "";
      yield* hub.complete("vm-1", operationId, { ok: false, cause: "pgbackrest exited 1" });
      const late = yield* hub.complete("vm-1", operationId, { ok: true });
      expect(late).toBe(false);
      return yield* Fiber.join(asked);
    }),
  );
  expect(reply).toEqual({ ok: false, cause: "pgbackrest exited 1" });
});

test("the certificate subject names the VM; anything else is refused", () => {
  expect(vmIdFromSubject("CN=vm-agent-01")).toBe("agent-01");
  expect(vmIdFromSubject("O=scalia, CN=vm-agent-01")).toBe("agent-01");
  expect(vmIdFromSubject("CN=ci-push")).toBeUndefined();
  expect(vmIdFromSubject("CN=vm-Upper")).toBeUndefined();
  expect(vmIdFromSubject(undefined)).toBeUndefined();
});

// The route refuses a connection without a VM subject before any upgrade. The happy path needs a real client
// certificate or a header from the TLS terminator, so it is covered by the deployment check, not here.
test("GET /agent/sync without a VM subject is refused with 401", async () => {
  const port = 36000 + Math.floor(Math.random() * 20000);
  const server = HttpRouter.serve(agentSyncRoute, { disableLogger: true }).pipe(
    Layer.provideMerge(BunHttpServer.layer({ port, hostname: "127.0.0.1" })),
    Layer.provideMerge(AgentHub.layer),
    Layer.provideMerge(RpcSerialization.layerJson),
    Layer.provideMerge(Layer.succeed(CertificateIssuer, { renew: () => Effect.die("unused") })),
    Layer.provideMerge(Layer.succeed(PanelStore, createInMemoryStore())),
    Layer.provideMerge(Layer.succeed(MetricsStore, unconfiguredMetricsStore)),
    Layer.provideMerge(Layer.succeed(BackupFactsRows, unconfiguredBackupFactsRows)),
  );
  const status = await Effect.runPromise(
    Effect.scoped(
      Layer.launch(server).pipe(
        Effect.forkScoped,
        Effect.andThen(
          Effect.promise(async () => {
            for (let attempt = 0; attempt < 200; attempt++) {
              try {
                const response = await fetch(`http://127.0.0.1:${port}/agent/sync`);
                return response.status;
              } catch {
                await new Promise((resolve) => setTimeout(resolve, 50));
              }
            }
            return -1;
          }),
        ),
      ),
    ),
  );
  expect(status).toBe(401);
});

// Bug (assessed 2026-11-28, sc004 run): the hub numbers events from 1 in memory. After a panel restart an agent resumes from
// the number it last acknowledged (here 7), so the new events (1 and 2) sat below its cursor and were never delivered, and the
// operations stalled. The agent refuses a gap (agent sync.ts recordEvent), so the unacknowledged events must take its cursor.
test("after a panel restart the unacknowledged events take the agent's cursor, so it gets an unbroken sequence", async () => {
  const seen = await run(
    Effect.gen(function* () {
      const hub = yield* AgentHub;
      yield* hub.publish("vm-1", { kind: "desired", version: 1, replicas: [] });
      yield* hub.publish("vm-1", { kind: "desired", version: 2, replicas: [] });
      const delivered = yield* Stream.runCollect(hub.follow("vm-1", 7).pipe(Stream.take(2))).pipe(
        Effect.timeoutOption("2 seconds"),
      );
      return Option.match(delivered, {
        onNone: () => [] as ReadonlyArray<number>,
        onSome: (events) => [...events].map((event) => event.seq),
      });
    }),
  );
  expect(seen).toEqual([7, 8]);
});

// Bug decommission-revocation-memory: the revocation of a decommissioned VM lived only in the hub's memory. After a panel restart
// the VM, whose certificate stays valid for up to 24 hours, could open /agent/sync again. The decommissioned state is persisted, so
// the route refuses that VM before any upgrade.
test("GET /agent/sync from a decommissioned VM is refused with 403, even with a fresh hub", async () => {
  const store = createInMemoryStore();
  const vmId = "3c1f2a4b-5d6e-4f70-8a9b-0c1d2e3f4a5b";
  await store.vms.put({
    id: vmId,
    orgId: "org-1",
    name: "old",
    roles: ["worker"],
    state: "decommissioned",
  });
  const port = 36000 + Math.floor(Math.random() * 20000);
  const server = HttpRouter.serve(agentSyncRoute, { disableLogger: true }).pipe(
    Layer.provideMerge(BunHttpServer.layer({ port, hostname: "127.0.0.1" })),
    Layer.provideMerge(AgentHub.layer),
    Layer.provideMerge(RpcSerialization.layerJson),
    Layer.provideMerge(Layer.succeed(CertificateIssuer, { renew: () => Effect.die("unused") })),
    Layer.provideMerge(Layer.succeed(PanelStore, store)),
    Layer.provideMerge(Layer.succeed(MetricsStore, unconfiguredMetricsStore)),
    Layer.provideMerge(Layer.succeed(BackupFactsRows, unconfiguredBackupFactsRows)),
  );
  const status = await Effect.runPromise(
    Effect.scoped(
      Layer.launch(server).pipe(
        Effect.forkScoped,
        Effect.andThen(
          Effect.promise(async () => {
            for (let attempt = 0; attempt < 50; attempt++) {
              try {
                const response = await fetch(`http://127.0.0.1:${port}/agent/sync`, {
                  headers: { "x-client-cert-subject": `CN=vm-${vmId}` },
                });
                return response.status;
              } catch {
                await new Promise((resolve) => setTimeout(resolve, 50));
              }
            }
            return -1;
          }),
        ),
      ),
    ),
  );
  expect(status).toBe(403);
});
