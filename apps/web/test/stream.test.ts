import { expect, test } from "bun:test";
import { BunHttpServer } from "@effect/platform-bun";
import { Unauthenticated } from "@scalia/contracts";
import { Cause, Duration, Effect, Exit, Layer, ManagedRuntime, Schema, Stream } from "effect";
import { HttpRouter } from "effect/http";
import { Rpc, RpcClient, RpcGroup, RpcSerialization, RpcServer } from "effect/rpc";
import { Socket } from "effect/socket";
import { resumable } from "@/rpc/stream";

// Spike (plan Risk 1): a real stream over a WebSocket RPC route, the server goes away mid-stream and comes back.
// Each item is a position; the client must continue right after the last one it saw, with no gap and no repeat.
const Feed = RpcGroup.make(
  Rpc.make("feed", { payload: { after: Schema.Int }, success: Schema.Int, stream: true }),
);
const handlers = Feed.toLayer({
  feed: ({ after }) =>
    Stream.iterate(after + 1, (n) => n + 1).pipe(
      Stream.tap(() => Effect.sleep(Duration.millis(50))),
    ),
});

const startServer = (port: number) =>
  ManagedRuntime.make(
    HttpRouter.serve(
      RpcServer.layer(Feed).pipe(
        Layer.provide(handlers),
        Layer.provide(RpcServer.layerProtocolWebsocket({ path: "/rpc/ws" })),
        Layer.provide(RpcSerialization.layerJson),
      ),
      { disableLogger: true },
    ).pipe(Layer.provideMerge(BunHttpServer.layer({ port }))),
  );

test("a dropped stream resumes after the last position, without gap or repeat @002-web @FR-014", async () => {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const server = startServer(port);
  await server.runPromise(Effect.void);

  // Every socket the client opens, so the test can cut the live one like a network drop would.
  const sockets: WebSocket[] = [];
  const wsConstructor = Layer.succeed(Socket.WebSocketConstructor)((url) => {
    const ws = new WebSocket(url);
    sockets.push(ws);
    return ws as never;
  });

  const client = Layer.mergeAll(
    RpcClient.layerProtocolSocket({ retryTransientErrors: true }).pipe(
      Layer.provide(Socket.layerWebSocket(`ws://127.0.0.1:${port}/rpc/ws`)),
      Layer.provide(wsConstructor),
    ),
  ).pipe(Layer.provide(RpcSerialization.layerJson));

  const seen: number[] = [];
  let reconnects = 0;
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const rpc = yield* RpcClient.make(Feed);
        yield* resumable((last: number | undefined) => rpc.feed({ after: last ?? 0 }), {
          onReconnecting: () => {
            reconnects++;
          },
        }).pipe(
          Stream.tap((n) =>
            Effect.sync(() => {
              seen.push(n);
              // Force the disconnect: the live socket drops as on a network failure (abnormal close code).
              if (n === 3) sockets.at(-1)?.close(4001, "network drop");
            }),
          ),
          Stream.take(6),
          Stream.runDrain,
          Effect.timeout(Duration.seconds(10)),
        );
      }).pipe(Effect.provide(client)),
    ),
  );
  await server.dispose();

  expect(seen).toEqual([1, 2, 3, 4, 5, 6]);
  expect(reconnects).toBeGreaterThan(0);
  expect(sockets.length).toBeGreaterThan(1);
});

// A refusal (an expired session) is the answer of the server, not a dropped connection: the stream ends at once and the
// error reaches the caller, instead of reconnecting forever.
test("a refusal ends the stream and reaches the caller, with no reconnect @002-web @FR-014", async () => {
  let opened = 0;
  let reconnects = 0;
  const refused = new Unauthenticated({ cause: "Your session has ended.", fix: "Sign in again." });
  const exit = await Effect.runPromiseExit(
    resumable(
      (): Stream.Stream<number, Unauthenticated> => {
        opened++;
        return Stream.fail(refused);
      },
      { onReconnecting: () => reconnects++ },
    ).pipe(Stream.runDrain, Effect.timeout(Duration.seconds(5))),
  );
  expect(Exit.isFailure(exit)).toBe(true);
  if (Exit.isFailure(exit)) expect(Cause.squash(exit.cause)).toBe(refused);
  expect(opened).toBe(1);
  expect(reconnects).toBe(0);
});

// A socket that drops is a connection problem: the stream reopens after the last item and the screen says so.
test("a transport failure reconnects after the last item received @002-web @FR-014", async () => {
  let opened = 0;
  let reconnects = 0;
  const items = await Effect.runPromise(
    resumable(
      (): Stream.Stream<number, Error> => {
        opened++;
        return opened === 1
          ? Stream.make(1).pipe(Stream.concat(Stream.fail(new Error("socket dropped"))))
          : Stream.make(2, 3);
      },
      { onReconnecting: () => reconnects++ },
    ).pipe(Stream.runCollect),
  );
  expect([...items]).toEqual([1, 2, 3]);
  expect(opened).toBe(2);
  expect(reconnects).toBe(1);
});
