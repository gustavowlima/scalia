// The agent side of agent.sync against a fake panel: the real Effect RPC server and client talk over a WebSocket on
// localhost. Covers the boot gate, the numbered stream, acknowledgements, and resume from the saved cursor.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BunHttpServer, BunServices } from "@effect/platform-bun";
import { AgentRpc, type SyncEvent } from "@scalia/contracts";
import { Effect, Layer, Stream } from "effect";
import { HttpRouter } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";
import type { OperationOutcome, SyncHandlerSet } from "@/net/sync";
import { runSync, SyncHandlers } from "@/net/sync";

let dir = "";
let port = 0;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "scalia-sync-"));
  // A port the system hands out, never one picked at random that another test may hold.
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  port = probe.port;
  probe.stop(true);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const OP_ID = "0f8fad5b-d9cb-469f-a165-8c45a5c3b9b1";
const EVENTS: ReadonlyArray<SyncEvent> = [
  { seq: 1, event: { kind: "desired", version: 1, replicas: [{ id: "web-1", image: "app:1" }] } },
  {
    seq: 2,
    event: {
      kind: "operation",
      operationId: OP_ID,
      operation: { op: "service.start", unit: "web-1" },
    },
  },
  {
    seq: 3,
    event: {
      kind: "address-sets",
      sets: { "shop.prod": [{ service: "web", ip: "10.96.1.5", healthy: true }] },
    },
  },
];

// The fake panel: serves the events from the requested number, and records what the agent sends back.
const panel = () => {
  const syncCalls: number[] = [];
  const acks: number[] = [];
  const results: Array<{ operationId: string; ok: boolean }> = [];
  const handlers = AgentRpc.toLayer({
    "agent.sync": ({ fromSeq }) => {
      syncCalls.push(fromSeq);
      return Stream.fromIterable(EVENTS.filter((event) => event.seq >= fromSeq));
    },
    "agent.ack": ({ seq }) =>
      Effect.sync(() => {
        acks.push(seq);
      }),
    "agent.result": ({ operationId, ok }) =>
      Effect.sync(() => {
        results.push({ operationId, ok });
      }),
    "agent.renew": () => Effect.die("not used in this test"),
  });
  const server = HttpRouter.serve(
    RpcServer.layerHttp({ group: AgentRpc, path: "/rpc" }).pipe(
      Layer.provide(handlers),
      Layer.provide(RpcSerialization.layerJson),
    ),
    { disableLogger: true },
  ).pipe(Layer.provideMerge(BunHttpServer.layer({ port, hostname: "127.0.0.1" })));
  return { server, syncCalls, acks, results };
};

// What the agent did with each event, in order. The boot step writes to the same log.
const agentSide = (log: string[]): SyncHandlerSet => ({
  desired: (desired) =>
    Effect.sync(() => {
      log.push(`desired ${desired.version}`);
    }),
  addressSets: (sets) =>
    Effect.sync(() => {
      log.push(`sets ${Object.keys(sets).join(",")}`);
    }),
  operation: (operation) =>
    Effect.sync((): OperationOutcome => {
      log.push(`operation ${operation.op}`);
      return { ok: true };
    }),
});

// Runs the agent for a short time against the fake panel, then stops it.
const runAgent = (log: string[], cursorPath: string) =>
  Effect.runPromise(
    runSync({
      url: `ws://127.0.0.1:${port}/rpc`,
      cursorPath,
      boot: Effect.sync(() => {
        log.push("boot");
      }),
    }).pipe(
      Effect.timeoutOption("2500 millis"),
      Effect.provideService(SyncHandlers, agentSide(log)),
      Effect.provide(BunServices.layer),
      Effect.scoped,
    ),
  );

const listening = async () => {
  for (let i = 0; i < 100; i++) {
    const open = await Bun.connect({ hostname: "127.0.0.1", port, socket: { data() {} } }).then(
      (socket) => {
        socket.end();
        return true;
      },
      () => false,
    );
    if (open) return;
    await Bun.sleep(50);
  }
  throw new Error(`the fake panel never listened on ${port}`);
};

const withPanel = <A>(body: (fake: ReturnType<typeof panel>) => Promise<A>) => {
  const fake = panel();
  return Effect.runPromise(
    Effect.scoped(
      Layer.launch(fake.server).pipe(
        Effect.forkScoped,
        // The agent's window starts only once the fake panel accepts connections.
        Effect.andThen(Effect.promise(() => listening())),
        Effect.andThen(Effect.promise(() => body(fake))),
      ),
    ),
  );
};

test("boot runs before the first sync, the events are handled in order, and each one is acknowledged", async () => {
  const log: string[] = [];
  const cursorPath = join(dir, "sync-cursor.json");
  await withPanel(async (fake) => {
    await runAgent(log, cursorPath);
    expect(fake.syncCalls[0]).toBe(1);
    expect(fake.acks).toEqual([1, 2, 3]);
    expect(fake.results).toEqual([{ operationId: OP_ID, ok: true }]);
  });
  // The boot step ran first; then each event was handled once, in number order.
  expect(log).toEqual(["boot", "desired 1", "operation service.start", "sets shop.prod"]);
  expect(JSON.parse(await readFile(cursorPath, "utf8"))).toEqual({ lastAcked: 3 });
});

test("a restart resumes from the saved cursor and does not replay acknowledged events", async () => {
  const log: string[] = [];
  const cursorPath = join(dir, "sync-cursor.json");
  await writeFile(cursorPath, JSON.stringify({ lastAcked: 2 }));
  await withPanel(async (fake) => {
    await runAgent(log, cursorPath);
    expect(fake.syncCalls[0]).toBe(3);
    expect(fake.acks).toEqual([3]);
  });
  expect(log).toEqual(["boot", "sets shop.prod"]);
});

test("a damaged cursor file stops the session instead of guessing where to resume", async () => {
  const log: string[] = [];
  const cursorPath = join(dir, "sync-cursor.json");
  await writeFile(cursorPath, "{ not json");
  await withPanel(async (fake) => {
    await runAgent(log, cursorPath);
    expect(fake.syncCalls.length).toBe(0);
  });
  expect(log).toEqual(["boot"]);
});
