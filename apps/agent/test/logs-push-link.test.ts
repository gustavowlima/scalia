import { expect, test } from "bun:test";
import { BunHttpServer } from "@effect/platform-bun";
import { AgentLogsRpc } from "@scalia/contracts";
import { Effect, Fiber, Layer, Schedule } from "effect";
import { HttpRouter } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";
import { LogWindows } from "@/logs/window";
import { runLogPush } from "@/net/logs-push";

// ADR-034 over the wire: the agent's log push reaches a panel's agent.logs handler on a real WebSocket, in sequence order,
// in batches of at most 100 lines.

const port = 36000 + Math.floor(Math.random() * 20000);

test("the push delivers a replica's window to the panel in sequence order, in batches of at most 100", async () => {
  const received: Array<{ replicaId: string; fromSeq: number; lines: string[] }> = [];
  const handlers = AgentLogsRpc.toLayer({
    "agent.logs": ({ replicaId, fromSeq, lines }) =>
      Effect.sync(() => {
        received.push({ replicaId, fromSeq, lines: lines.map((line) => line.line) });
      }),
  });
  const server = HttpRouter.serve(
    RpcServer.layerHttp({ group: AgentLogsRpc, path: "/rpc" }).pipe(
      Layer.provide(handlers),
      Layer.provide(RpcSerialization.layerJson),
    ),
    { disableLogger: true },
  ).pipe(Layer.provideMerge(BunHttpServer.layer({ port, hostname: "127.0.0.1" })));

  const program = Effect.gen(function* () {
    const windows = yield* LogWindows;
    yield* windows.append(
      "rep-1",
      Array.from({ length: 230 }, (_, index) => ({ at: `t${index}`, line: `line ${index}` })),
    );
    const fiber = yield* Effect.forkChild(
      runLogPush({
        url: `ws://127.0.0.1:${port}/rpc`,
        tls: undefined,
        say: () => Effect.void,
        retry: Schedule.spaced("50 millis"),
      }),
    );
    // The last 30 lines are short, so they go once their oldest has waited a second.
    yield* Effect.sleep("2500 millis");
    yield* Fiber.interrupt(fiber);
    return yield* windows.pending("rep-1", 1000);
  });

  const left = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* Effect.forkScoped(Layer.launch(server));
        yield* Effect.sleep("100 millis");
        return yield* program;
      }),
    ).pipe(Effect.provide(LogWindows.layer)),
  );
  expect(received.map((batch) => batch.fromSeq)).toEqual([1, 101, 201]);
  expect(received.map((batch) => batch.lines.length)).toEqual([100, 100, 30]);
  expect(received.every((batch) => batch.replicaId === "rep-1")).toBe(true);
  expect(received.flatMap((batch) => batch.lines)).toEqual(
    Array.from({ length: 230 }, (_, index) => `line ${index}`),
  );
  expect(left).toEqual([]);
});
