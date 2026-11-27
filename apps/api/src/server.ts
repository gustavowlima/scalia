import { BunHttpServer, BunRuntime } from "@effect/platform-bun";
import { PanelRpc, Unauthenticated } from "@scalia/contracts";
import { Config, Effect, Layer, Option, Redacted } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";
import type { DrainContext } from "evlog";
import type { AuditSink } from "@/audit/pipeline";
import { installAuditDrain } from "@/audit/pipeline";
import { createAuth, makeAuthDb } from "@/auth";
import { PanelHandlers } from "@/rpc/handlers";
import { createPostgresStore } from "@/rpc/pg-store";
import type { AuthenticatorShape, DeployDriver } from "@/rpc/ports";
import {
  Authenticator,
  bearerToken,
  DeployDriverPort,
  denyAllAuthenticator,
  unavailableDeployDriver,
} from "@/rpc/ports";
import type { AuditRecord, Store } from "@/rpc/store";
import { createInMemoryStore, PanelStore } from "@/rpc/store";

// Default deny: every /rpc request must carry a token the authenticator accepts before any procedure runs.
// The authenticator is passed in at build time: a middleware with a service requirement has no layer type in Effect v4.
const rpcAuth = (authenticator: AuthenticatorShape) =>
  HttpRouter.middleware((app) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const token = bearerToken(request.headers.authorization);
      const principal =
        token === undefined ? null : yield* Effect.promise(() => authenticator.authenticate(token));
      if (principal !== null) return yield* app;
      return yield* HttpServerResponse.schemaJson(Unauthenticated)(
        new Unauthenticated({
          cause: "The request has no valid bearer token in the Authorization header.",
          fix: "Send 'Authorization: Bearer <token>' with a token issued by the panel.",
        }),
        { status: 401 },
      );
    }),
  ).layer;

const healthRoute = HttpRouter.add(
  "GET",
  "/health",
  HttpServerResponse.jsonUnsafe({ status: "ok" }),
);

export type AuthHandler = { readonly handler: (request: Request) => Promise<Response> };

export type ServerOptions = {
  readonly store?: Store;
  readonly authenticator?: AuthenticatorShape;
  readonly driver?: DeployDriver;
  // Better Auth. Absent when no database is configured, so /api/auth is not served.
  readonly auth?: AuthHandler | undefined;
};

// Better Auth serves its own routes (sign-in, sign-up, device flow, organizations) under /api/auth. It checks sessions
// itself, so it sits outside the /rpc bearer gate.
const authRoute = (auth: AuthHandler) =>
  HttpRouter.add("*", "/api/auth/*", (request) =>
    Effect.gen(function* () {
      const web = yield* HttpServerRequest.toWeb(request);
      const response = yield* Effect.promise(() => auth.handler(web));
      return HttpServerResponse.fromWeb(response);
    }),
  );

// Maps one audit record from the evlog drain to the contract's AuditEvent. A record without a hash breaks the chain, so it is refused.
export const toAuditRecord = (ctx: DrainContext): AuditRecord => {
  const audit = ctx.event.audit;
  if (audit === undefined || audit.hash === undefined) {
    throw new Error("audit record reached the sink without a hash; the hash chain is broken");
  }
  return {
    id: audit.hash,
    actor: `${audit.actor.type}:${audit.actor.id}`,
    action: audit.action,
    target: audit.target === undefined ? "" : `${audit.target.type}:${audit.target.id}`,
    result: audit.outcome,
    at: ctx.event.timestamp,
  };
};

// Writes each audited record twice: the contract row (store.audit) and the whole hashed record for the chain
// (store.auditChain, read by audit.query and audit.export). The row goes first: if the chain write fails, the row is
// kept and audit.export refuses with a Conflict (it counts rows against chain records), so the gap is seen, not lost.
export const auditSinkFor =
  (store: Store): AuditSink =>
  async (ctx) => {
    await store.audit.append(toAuditRecord(ctx));
    await store.auditChain.append(ctx);
  };

const rpcRoute = (options: ServerOptions) =>
  RpcServer.layerHttp({
    group: PanelRpc,
    path: "/rpc",
    protocol: "http",
  }).pipe(
    Layer.provide(RpcSerialization.layerJson),
    Layer.provide(rpcAuth(options.authenticator ?? denyAllAuthenticator)),
    Layer.provide(PanelHandlers),
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(PanelStore, options.store ?? createInMemoryStore()),
        Layer.succeed(Authenticator, options.authenticator ?? denyAllAuthenticator),
        Layer.succeed(DeployDriverPort, options.driver ?? unavailableDeployDriver),
      ),
    ),
  );

// Builds the HTTP server on the given port; port 0 lets the OS pick a free one (used by tests).
export const makeServerLayer = (port: number, options: ServerOptions = {}) =>
  HttpRouter.serve(
    Layer.mergeAll(
      healthRoute,
      rpcRoute(options),
      options.auth === undefined ? Layer.empty : authRoute(options.auth),
    ),
    { disableLogger: true },
  ).pipe(Layer.provideMerge(BunHttpServer.layer({ port })));

const PortFromEnv = Config.Port("SCALIA_API_PORT").pipe(Config.withDefault(8080));
// Presence only: the URL itself is read by PanelDbLive, so it is never copied or logged here.
const DbUrlFromEnv = Config.option(Config.Redacted("SCALIA_DB_URL"));
// Required on every start: the server refuses to start without it. The value is never logged.
const AuthSecretFromEnv = Config.Redacted("BETTER_AUTH_SECRET");
// Public address of this API, required when auth is mounted (SCALIA_DB_URL set). Example: https://panel.example.com
const BaseUrlFromEnv = Config.NonEmptyString("BETTER_AUTH_URL");

// Production wiring: SCALIA_DB_URL selects Postgres, otherwise the in-memory store is used. The audit trail goes through the hash-chained drain into the chosen store, and the drain is flushed on shutdown.
export const ServerLive = Layer.unwrap(
  Effect.gen(function* () {
    const port = yield* PortFromEnv;
    const dbUrl = yield* DbUrlFromEnv;
    const authSecret = yield* AuthSecretFromEnv;
    const store = Option.isSome(dbUrl) ? createPostgresStore() : createInMemoryStore();
    let auth: AuthHandler | undefined;
    if (Option.isSome(dbUrl)) {
      const baseURL = yield* BaseUrlFromEnv;
      auth = createAuth({
        db: makeAuthDb(Redacted.value(dbUrl.value)),
        secret: Redacted.value(authSecret),
        baseURL,
      });
    }
    // The chains continue from the stored heads, so a restart does not break them (audit/pipeline.ts).
    const heads = yield* Effect.promise(() => store.auditChain.heads());
    const drain = installAuditDrain(auditSinkFor(store), heads);
    yield* Effect.addFinalizer(() => Effect.promise(() => drain.flush()));
    return makeServerLayer(port, { store, auth });
  }),
);

if (import.meta.main) {
  BunRuntime.runMain(Layer.launch(ServerLive));
}
