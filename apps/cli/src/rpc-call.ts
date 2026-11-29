// The connection to the panel and the one unary call every CLI command makes (split out of rpc-client.ts): the URL and token
// from the config, the bearer HTTP transport, and the mapping of every failure to a PlatError with cause and fix.
import { Duration, Effect, type FileSystem, Layer, type Path, Predicate } from "effect";
import { FetchHttpClient, HttpClient, HttpClientError, HttpClientRequest } from "effect/http";
import { type Rpc, RpcClient, RpcClientError, type RpcGroup, RpcSerialization } from "effect/rpc";
import { PlatError } from "@/client";
import { readConfig } from "@/config";

// The panel serves its RPC procedures under this path (apps/api/src/server.ts).
const RPC_PATH = "/rpc";
// A silent panel must not hang a command forever.
const DEFAULT_TIMEOUT = Duration.seconds(30);

export interface PanelConnection {
  readonly url: string;
  readonly token: string;
}

const notLoggedIn = new PlatError({
  message: "not logged in to the panel",
  cause: "The panel rejected the request or no API token is stored for this VM.",
  fix: "Run `scalia login` to store a valid API token for this VM.",
});

const isHttpUrl = (value: string): boolean => {
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
};

const loadConfig = readConfig.pipe(
  Effect.mapError(
    (error) => new PlatError({ message: error.message, cause: error.cause, fix: error.fix }),
  ),
);

// The URL comes from the config file, then SCALIA_PANEL_URL. The token comes only from the config file.
export const resolvePanelConnection: Effect.Effect<
  PanelConnection,
  PlatError,
  FileSystem.FileSystem | Path.Path
> = Effect.gen(function* () {
  const config = yield* loadConfig;
  const url = config.panelUrl ?? Bun.env.SCALIA_PANEL_URL;
  if (url === undefined || url.trim() === "") {
    return yield* Effect.fail(
      new PlatError({
        message: "no panel URL is configured",
        cause: "This VM does not know which panel to talk to yet.",
        fix: "Run `scalia login` to connect this VM to a panel, or set SCALIA_PANEL_URL to the panel's http or https address.",
      }),
    );
  }
  if (!isHttpUrl(url)) {
    return yield* Effect.fail(
      new PlatError({
        message: "the panel URL is not an http or https address",
        cause: `"${url}" is not an http or https URL.`,
        fix: "Run `scalia login` with the panel's address, or correct SCALIA_PANEL_URL.",
      }),
    );
  }
  if (config.panelToken === undefined) {
    return yield* Effect.fail(notLoggedIn);
  }
  return { url: url.trim().replace(/\/+$/, ""), token: config.panelToken };
});

// The HTTP client adds the bearer token and fails non-2xx answers before the RPC protocol reads the body.
const panelHttpClient = (connection: PanelConnection) =>
  Layer.effect(
    HttpClient.HttpClient,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      return HttpClient.filterStatusOk(
        HttpClient.mapRequest(client, HttpClientRequest.bearerToken(connection.token)),
      );
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer));

const protocolFor = (connection: PanelConnection) =>
  RpcClient.layerProtocolHttp({ url: `${connection.url}${RPC_PATH}` }).pipe(
    Layer.provide(panelHttpClient(connection)),
    Layer.provide(RpcSerialization.layerJson),
  );

const tagOf = (error: unknown): string | undefined =>
  Predicate.hasProperty(error, "_tag") && Predicate.isString(error._tag) ? error._tag : undefined;

const describeCause = (error: unknown): string => {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return JSON.stringify(error) ?? String(error);
};

// The panel answers NotImplemented when a procedure exists in the contract but not in this panel build.
// Defects cross the wire as Errors that keep the name and message but not a custom _tag, so all three are checked.
const isNotImplemented = (error: unknown): boolean =>
  tagOf(error) === "NotImplemented" ||
  (error instanceof Error &&
    (error.name === "NotImplemented" || error.message.includes("NotImplemented")));

// Every failure a unary panel call can produce becomes a PlatError with cause and fix, never a defect.
const toPlatError = (url: string, error: unknown): PlatError => {
  if (error instanceof PlatError) return error;
  if (isNotImplemented(error)) {
    return new PlatError({
      message: "this operation is not available in this panel version yet",
      cause: "The panel answered NotImplemented for this request.",
      fix: "Upgrade the panel to a version that offers this operation, then run the command again.",
    });
  }
  if (error instanceof RpcClientError.RpcClientError) {
    // The serialized reason keeps the original StatusCodeError, which carries the HTTP response.
    const { reason } = error;
    if (reason._tag === "HttpError" && reason.cause instanceof HttpClientError.StatusCodeError) {
      const { status } = reason.cause.response;
      if (status === 401) return notLoggedIn;
      return new PlatError({
        message: "the panel rejected the request",
        cause: `${url} answered HTTP ${status}.`,
        fix: "Check that the panel is healthy and the panel URL is right, then run the command again.",
      });
    }
    return new PlatError({
      message: "could not reach the panel",
      cause: `${url} did not accept the connection: ${error.message}`,
      fix: "Check that the panel is running at this address and that this VM can reach it, then run the command again.",
    });
  }
  const tag = tagOf(error);
  if (tag === "TimeoutError") {
    return new PlatError({
      message: "the panel did not answer in time",
      cause: `No response from ${url} before the timeout.`,
      fix: "Check that the panel is running and reachable, then run the command again.",
    });
  }
  // Contract errors (NotFound, Forbidden, ...) already carry cause and fix.
  if (tag !== undefined && typeof error === "object" && error !== null) {
    const { cause, fix } = error as { readonly cause?: unknown; readonly fix?: unknown };
    if (typeof cause === "string" && typeof fix === "string") {
      return new PlatError({ message: `the panel refused the request (${tag})`, cause, fix });
    }
  }
  return new PlatError({
    message: "the panel call failed",
    cause: describeCause(error),
    fix: "Run the command again; if it keeps failing, check the panel URL with `scalia login`.",
  });
};

// Runs one unary call against the panel. Streams need a scope that outlives the consumer, so they get their own helper.
export const callPanel = <Rpcs extends Rpc.Any, A, E>(
  group: RpcGroup.RpcGroup<Rpcs>,
  use: (client: RpcClient.RpcClient<Rpcs, RpcClientError.RpcClientError>) => Effect.Effect<A, E>,
  options: { readonly timeout?: Duration.Input } = {},
): Effect.Effect<A, PlatError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const connection = yield* resolvePanelConnection;
    const timeout = options.timeout ?? DEFAULT_TIMEOUT;
    return yield* Effect.scoped(
      RpcClient.make(group).pipe(
        Effect.flatMap((client) =>
          use(client).pipe(
            Effect.timeout(timeout),
            // A handler defect on the panel must reach the user as a PlatError, not as a crash.
            Effect.catchDefect((defect) => Effect.fail(toPlatError(connection.url, defect))),
          ),
        ),
        Effect.provide(protocolFor(connection)),
        Effect.mapError((error) => toPlatError(connection.url, error)),
      ),
    );
  });

// The organization comes from the config file; `scalia login` stores it next to the token.
export const resolveOrgId: Effect.Effect<string, PlatError, FileSystem.FileSystem | Path.Path> =
  Effect.gen(function* () {
    const config = yield* loadConfig;
    const orgId = config.orgId?.trim();
    if (orgId === undefined || orgId === "") {
      return yield* Effect.fail(
        new PlatError({
          message: "no organization is set for this VM",
          cause:
            "The config file has no orgId, so the panel cannot tell which organization this command works in.",
          fix: 'Run `scalia login` to store the organization for this VM, or add an "orgId" field to the config file.',
        }),
      );
    }
    return orgId;
  });
