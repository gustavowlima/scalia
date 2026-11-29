import { PanelRpc, Unauthenticated } from "@scalia/contracts";
import { Cause, Effect, Exit, Layer, Option, Schema, Stream } from "effect";
import { FetchHttpClient, HttpClient, HttpClientError, HttpClientRequest } from "effect/http";
import { RpcClient, RpcClientError, type RpcGroup, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";

// D-PL-1. Same origin as the panel: the session cookie goes along by default and no token ever reaches JS (FR-003).
export type Panel = RpcClient.RpcClient<
  RpcGroup.Rpcs<typeof PanelRpc>,
  RpcClientError.RpcClientError
>;

const origin = () => globalThis.location.origin;

// Every call carries the anti-CSRF header the panel requires on /rpc (FR-004). Non-2xx answers fail the call.
const browserClient = Layer.effect(
  HttpClient.HttpClient,
  Effect.map(HttpClient.HttpClient, (client) =>
    HttpClient.filterStatusOk(
      HttpClient.mapRequest(client, HttpClientRequest.setHeader("x-scalia-csrf", "1")),
    ),
  ),
).pipe(Layer.provide(FetchHttpClient.layer));

const http = RpcClient.layerProtocolHttp({ url: `${origin()}/rpc` }).pipe(
  Layer.provide(Layer.mergeAll(RpcSerialization.layerJson, browserClient)),
);

// Streams (logs.tail, operation.watch) go over /rpc/ws; the socket reopens after a drop (FR-005, FR-014).
// retryTransientErrors is off: a socket that fails to open is reported to the stream, which shows "reconnecting" and
// retries on its own schedule. With it on, the RPC client retried an open failure silently, and the screen never knew.
const ws = RpcClient.layerProtocolSocket({ retryTransientErrors: false }).pipe(
  Layer.provide(Socket.layerWebSocket(`${origin().replace(/^http/, "ws")}/rpc/ws`)),
  Layer.provide(Socket.layerWebSocketConstructorGlobal),
  Layer.provide(RpcSerialization.layerJson),
);

// The panel's cause and fix are shown as they are, but one long sentence must not fill the screen: each is cut to
// 200 characters (ellipsis included) at a word boundary.
const TEXT_CAP = 200;
export const capText = (text: string): string => {
  if (text.length <= TEXT_CAP) return text;
  const cut = text.slice(0, TEXT_CAP - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > 0 ? cut.slice(0, space) : cut).trimEnd()}…`;
};

// A 401 names its cause and fix in the body the panel wrote (a refused API token says why). The body is read here,
// where the Effect is, and a body that decodes as Unauthenticated replaces the status error, so toUiError shows the
// panel's text (capped). A body that does not decode keeps the status error and toUiError shows the fixed 401 text.
const UnauthenticatedBody = Schema.fromJsonString(Unauthenticated);
const withRefusalBody = <E>(error: E) =>
  Effect.gen(function* () {
    if (!(error instanceof RpcClientError.RpcClientError)) return yield* Effect.fail(error);
    const { reason } = error;
    if (
      reason._tag !== "HttpError" ||
      reason.kind !== "StatusCodeError" ||
      !(reason.cause instanceof HttpClientError.StatusCodeError) ||
      reason.cause.response.status !== 401
    ) {
      return yield* Effect.fail(error);
    }
    const text = yield* reason.cause.response.text.pipe(Effect.orElseSucceed(() => ""));
    const refusal = Option.getOrUndefined(Schema.decodeUnknownOption(UnauthenticatedBody)(text));
    if (refusal === undefined) return yield* Effect.fail(error);
    return yield* Effect.fail(
      new Unauthenticated({ cause: capText(refusal.cause), fix: capText(refusal.fix) }),
    );
  });

// One request or mutation. A failure rejects with the contract error itself (NotFound, ValidationError, ...).
export const call = async <A, E>(use: (panel: Panel) => Effect.Effect<A, E>): Promise<A> => {
  const exit = await Effect.runPromiseExit(
    Effect.scoped(
      RpcClient.make(PanelRpc).pipe(
        Effect.flatMap(use),
        Effect.provide(http),
        Effect.catch((error) => withRefusalBody(error)),
      ),
    ),
  );
  if (Exit.isSuccess(exit)) return exit.value;
  throw Cause.squash(exit.cause);
};

// One live stream. Returns a function that closes it.
export const watch = <A, E>(
  open: (panel: Panel) => Stream.Stream<A, E>,
  onItem: (item: A) => void,
  onError?: (error: unknown) => void,
): (() => void) => {
  const controller = new AbortController();
  Effect.runPromise(
    Effect.scoped(
      RpcClient.make(PanelRpc).pipe(
        Effect.flatMap((panel) =>
          // runForEachArray: one callback per chunk of items, not one Effect step per item (see stream.ts).
          Stream.runForEachArray(open(panel), (items) =>
            Effect.sync(() => {
              for (const item of items) onItem(item);
            }),
          ),
        ),
        Effect.provide(ws),
      ),
    ),
    { signal: controller.signal },
  ).catch((error) => {
    if (!controller.signal.aborted) onError?.(error);
  });
  return () => controller.abort();
};
