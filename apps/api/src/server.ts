import { BunHttpServer, BunRuntime } from "@effect/platform-bun";
import { Forbidden, PanelRpc, Unauthenticated } from "@scalia/contracts";
import { Cause, Config, Effect, Layer, Option, Predicate, Redacted } from "effect";
import { HttpMiddleware, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";
import type { DrainContext } from "evlog";
import { agentBootReportRoute } from "@/agent/boot-report";
import { unrecordedDeliveryKey, type VmDeliveryKey } from "@/agent/delivery-key";
import { storeVmFleet } from "@/agent/fleet";
import { AgentHub } from "@/agent/hub";
import { agentRegisterRoute } from "@/agent/register";
import type { RegistrationClaims } from "@/agent/registration-claims";
import { agentSyncRoute } from "@/agent/route";
import { CertificateIssuer } from "@/agent/rpc";
import type { AuditSink } from "@/audit/pipeline";
import { installAuditDrain } from "@/audit/pipeline";
import { createAuth, makeAuthDb, panelAuthenticator } from "@/auth";
import { BackupFactsRows, unconfiguredBackupFactsRows } from "@/databases/backup-facts-rows";
import type { RestoreDriver } from "@/databases/restore";
import type { ReplicaDriver } from "@/deploy/driver";
import type { DomainStore } from "@/domains/custom";
import { PanelStoreDomainStoreLive } from "@/domains/panel-store-domains";
import { PgDomainStoreLive } from "@/domains/pg-domain-store";
import { DnsTxtResolverLive } from "@/domains/txt-dns";
import { checkBrowserRequest, originOf } from "@/http/browser-guard";
import { staticRoute } from "@/http/static";
import {
  MetricsStore,
  type MetricsStoreShape,
  unconfiguredMetricsStore,
} from "@/observability/metrics-store";
import { panelHandlers, type SecretKeys, type StorageProbeFactory } from "@/rpc/handlers";
import { createPostgresStore } from "@/rpc/pg-store";
import type { AuthenticatorShape, DeployDriver } from "@/rpc/ports";
import {
  Authenticator,
  authenticateRequest,
  DeployDriverPort,
  denyAllAuthenticator,
  isRefusal,
  unavailableDeployDriver,
} from "@/rpc/ports";
import type { AuditRecord, Store } from "@/rpc/store";
import { createInMemoryStore, PanelStore } from "@/rpc/store";
import type { VmFleetShape } from "@/vms/actions";
import { agentVmOperations } from "@/vms/operations";

// Default deny: every /rpc request must carry a credential the authenticator accepts before any procedure runs. A browser
// request must also pass the origin and anti-CSRF checks first (browser-guard.ts).
// The authenticator is passed in at build time: a middleware with a service requirement has no layer type in Effect v4.
const rpcAuth = (
  authenticator: AuthenticatorShape,
  panelOrigin: string | undefined,
  requireCsrfHeader: boolean,
) =>
  HttpRouter.middleware((app) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const refusal = checkBrowserRequest(request.headers, panelOrigin, { requireCsrfHeader });
      if (refusal !== null) {
        return yield* HttpServerResponse.schemaJson(Forbidden)(new Forbidden(refusal), {
          status: 403,
        });
      }
      const result = yield* Effect.promise(() =>
        authenticateRequest(authenticator, request.headers),
      );
      if (result !== null && !isRefusal(result)) return yield* app;
      // A refused API token (expired, revoked, unknown) names its cause and fix; a missing credential gets the generic answer.
      return yield* HttpServerResponse.schemaJson(Unauthenticated)(
        new Unauthenticated(
          isRefusal(result)
            ? result
            : {
                cause: "The request has no valid session cookie or bearer token.",
                fix: "Sign in to the panel, or send 'Authorization: Bearer <token>' with a token issued by the panel.",
              },
        ),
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
  // A replica driver in place of the fail-closed default: index.ts passes the Postgres one; tests pass fakes (test/support/e2e-panel.ts).
  readonly replicas?: ReplicaDriver;
  // Better Auth. Absent when no database is configured, so /api/auth is not served.
  readonly auth?: AuthHandler | undefined;
  // Public address of the panel; browser requests from any other origin are refused (FR-004, FR-005).
  readonly publicUrl?: string | undefined;
  // Starts a verified domain's first certificate (index.ts passes the ACME issuance). Absent: verifying records only.
  readonly issue?: ((host: string) => Effect.Effect<void>) | undefined;
  // The metrics store (VictoriaMetrics, ADR-034). Absent: pushed samples are dropped and metrics.query is refused with the fix.
  readonly metrics?: MetricsStoreShape | undefined;
  // The rows that keep the backup facts of each managed database (spec 005-database-backup-reliability). Absent: every report is refused.
  readonly backupFacts?: BackupFactsRows["Service"] | undefined;
  // The full replica move of a drain (deploy/replica-move.ts). Absent: the in-memory move (start on target, stop source).
  readonly replicaMove?: VmFleetShape["moveReplica"] | undefined;
  // The replicas a drain moves (deploy/replica-move.ts drainableReplicas). Absent: the store's replica list.
  readonly drainReplicas?: VmFleetShape["replicas"] | undefined;
  // The data key of each secret scope (crypto/scope-keys.ts) and the S3 probe that reads its credential from a secret
  // (storage/secret-probe.ts). Absent: secrets and storage tests are refused with the fix (no data key).
  readonly keys?: SecretKeys | undefined;
  readonly storage?: StorageProbeFactory | undefined;
  // The point-in-time restore driver (databases/agent-restore-driver.ts). Absent: a restore is refused with the fix.
  readonly restore?: RestoreDriver | undefined;
  // The custom-domain store. Absent: the panel store's own domain records (the in-memory mode and the tests).
  readonly domains?: Layer.Layer<DomainStore> | undefined;
  // Built panel (apps/web/dist). Absent: the API serves no pages.
  readonly webDist?: string | undefined;
  // Address to listen on. Absent: all interfaces (Bun's default). index.ts passes loopback, behind the TLS terminator.
  readonly hostname?: string | undefined;
  // The agent link: /agent/sync and /agent/register. The hub is one instance shared with the restore driver and the
  // jobs, so the caller builds it once. Absent: no agent routes (tests that do not serve agents).
  readonly agent?:
    | {
        readonly hub: Layer.Layer<AgentHub>;
        readonly issuer: Layer.Layer<CertificateIssuer>;
        readonly store: Store;
        readonly panelVersion: string;
        // Single-use registration claims. Absent: in memory, which a restart resets (tests only).
        readonly claims?: Layer.Layer<RegistrationClaims> | undefined;
        // The delivery key each VM registers with (the edge source seals to it). Absent: no key is recorded.
        readonly deliveryKey?: Layer.Layer<VmDeliveryKey> | undefined;
        // Runs after an edge VM registers (its ruleset is re-applied by the wiring). Absent: nothing runs.
        readonly onEdgeRegistered?: (() => Effect.Effect<void>) | undefined;
      }
    | undefined;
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

// The services the panel handlers need. The Postgres domain store comes in through options (ServerLive); otherwise the
// domain store is the panel store's own records. The VM fleet reads the store and the agent hub (the hub comes from the
// agent dependencies); the agent operations go over the agent link (vms/operations.ts, agentVmOperations).
const panelServices = (options: ServerOptions) => {
  const store = options.store ?? createInMemoryStore();
  return Layer.mergeAll(
    Layer.succeed(PanelStore, store),
    // The agent hub holds the log windows the agents push; the panel reads them from the same instance.
    options.agent?.hub ?? AgentHub.layer,
    Layer.succeed(Authenticator, options.authenticator ?? denyAllAuthenticator),
    Layer.succeed(DeployDriverPort, options.driver ?? unavailableDeployDriver),
    options.domains ?? PanelStoreDomainStoreLive(store),
    DnsTxtResolverLive,
    storeVmFleet(options.replicaMove, options.drainReplicas).pipe(
      Layer.provide(Layer.mergeAll(Layer.succeed(PanelStore, store), agentVmOperations)),
    ),
  );
};

// /rpc over HTTP for requests and /rpc/ws over WebSocket for streams (D-7). A browser cannot set headers on a WebSocket
// handshake, so /rpc/ws checks the origin and the session cookie, not the anti-CSRF header.
const rpcRoute = (options: ServerOptions, protocol: "http" | "websocket") =>
  RpcServer.layerHttp({
    group: PanelRpc,
    path: protocol === "http" ? "/rpc" : "/rpc/ws",
    protocol,
  }).pipe(
    Layer.provide(RpcSerialization.layerJson),
    Layer.provide(
      rpcAuth(
        options.authenticator ?? denyAllAuthenticator,
        originOf(options.publicUrl),
        protocol === "http",
      ),
    ),
    Layer.provide(
      panelHandlers({
        ...(options.replicas === undefined ? {} : { replicas: options.replicas }),
        ...(options.issue === undefined ? {} : { issue: options.issue }),
        ...(options.metrics === undefined ? {} : { metrics: options.metrics }),
        ...(options.keys === undefined ? {} : { keys: options.keys }),
        ...(options.storage === undefined ? {} : { storage: options.storage }),
        ...(options.restore === undefined ? {} : { restore: options.restore }),
      }),
    ),
    Layer.provide(panelServices(options)),
  );

// Without an agent configuration the agent routes are still mounted, but no CA is configured: a registration or a
// renewal is refused, and no VM is reachable through the sync stream. Tests and the in-memory mode take this path.
const unconfiguredAgent = (store: Store | undefined): NonNullable<ServerOptions["agent"]> => ({
  hub: AgentHub.layer,
  issuer: Layer.succeed(CertificateIssuer, {
    renew: () =>
      Effect.fail({
        _tag: "AgentRefusal" as const,
        cause: "no agent CA is configured on this panel, so no certificate can be signed",
      }),
  }),
  store: store ?? createInMemoryStore(),
  panelVersion: "0.0.0",
});

// The agent routes (/agent/sync, /agent/register) and the requirements they are provided with.
const agentRoutes = (agent: NonNullable<ServerOptions["agent"]>) =>
  Layer.mergeAll(
    agentSyncRoute,
    agentRegisterRoute(agent.panelVersion, agent.claims, agent.onEdgeRegistered),
    agentBootReportRoute,
  );
const agentDependencies = (
  agent: NonNullable<ServerOptions["agent"]>,
  metrics: MetricsStoreShape | undefined,
  backupFacts: BackupFactsRows["Service"] | undefined,
) =>
  Layer.mergeAll(
    RpcSerialization.layerJson,
    Layer.succeed(MetricsStore, metrics ?? unconfiguredMetricsStore),
    Layer.succeed(BackupFactsRows, backupFacts ?? unconfiguredBackupFactsRows),
    agent.hub,
    agent.issuer,
    Layer.succeed(PanelStore, agent.store),
    agent.deliveryKey ?? unrecordedDeliveryKey,
  );

// The request logger stays off (one line per request is noise), so a failed request (a defect or an unhandled error, answered
// 500) is logged here with its cause; a request that succeeds is not (bug silent-http-500).
// The client closed the connection before the answer: the server answers 499, and nothing failed on the panel's side.
const clientAbandoned = (cause: Cause.Cause<unknown>): boolean => {
  const error = Option.getOrUndefined(Cause.findErrorOption(cause));
  return Predicate.hasProperty(error, "status") && error.status === 499;
};
export const logFailedRequests = HttpMiddleware.make((app) =>
  app.pipe(
    Effect.tapCause((cause) =>
      Cause.hasInterruptsOnly(cause) || clientAbandoned(cause)
        ? Effect.void
        : Effect.logError("HTTP request failed", cause),
    ),
  ),
);

// Builds the HTTP server on the given port; port 0 lets the OS pick a free one (used by tests).
export const makeServerLayer = (port: number, options: ServerOptions = {}) => {
  const agent = options.agent ?? unconfiguredAgent(options.store);
  return HttpRouter.serve(
    Layer.mergeAll(
      healthRoute,
      rpcRoute(options, "http"),
      rpcRoute(options, "websocket"),
      options.auth === undefined ? Layer.empty : authRoute(options.auth),
      options.webDist === undefined ? Layer.empty : staticRoute(options.webDist),
      agentRoutes(agent),
    ),
    { disableLogger: true, middleware: logFailedRequests },
  ).pipe(
    Layer.provideMerge(
      BunHttpServer.layer({
        port,
        ...(options.hostname === undefined ? {} : { hostname: options.hostname }),
      }),
    ),
    Layer.provideMerge(agentDependencies(agent, options.metrics, options.backupFacts)),
  );
};

const PortFromEnv = Config.Port("SCALIA_API_PORT").pipe(Config.withDefault(8080));
// Presence only: the URL itself is read by PanelDbLive, so it is never copied or logged here.
const DbUrlFromEnv = Config.option(Config.Redacted("SCALIA_DB_URL"));
// Required on every start: the server refuses to start without it. The value is never logged.
const AuthSecretFromEnv = Config.Redacted("BETTER_AUTH_SECRET");
// Public address of this API, required when auth is mounted (SCALIA_DB_URL set). Example: https://panel.example.com
const BaseUrlFromEnv = Config.NonEmptyString("BETTER_AUTH_URL");
// Folder of the built panel; unset in development, where Vite serves it.
const WebDistFromEnv = Config.option(Config.NonEmptyString("SCALIA_WEB_DIST"));

// Production wiring: SCALIA_DB_URL selects Postgres, otherwise the in-memory store is used. The audit trail goes through the hash-chained drain into the chosen store, and the drain is flushed on shutdown.
export const ServerLive = Layer.unwrap(
  Effect.gen(function* () {
    const port = yield* PortFromEnv;
    const dbUrl = yield* DbUrlFromEnv;
    const authSecret = yield* AuthSecretFromEnv;
    const store = Option.isSome(dbUrl) ? createPostgresStore() : createInMemoryStore();
    let auth: ReturnType<typeof createAuth> | undefined;
    let publicUrl: string | undefined;
    if (Option.isSome(dbUrl)) {
      publicUrl = yield* BaseUrlFromEnv;
      auth = createAuth({
        db: makeAuthDb(Redacted.value(dbUrl.value)),
        secret: Redacted.value(authSecret),
        baseURL: publicUrl,
      });
    }
    const webDist = Option.getOrUndefined(yield* WebDistFromEnv);
    // The chains continue from the stored heads, so a restart does not break them (audit/pipeline.ts).
    const heads = yield* Effect.promise(() => store.auditChain.heads());
    const drain = installAuditDrain(auditSinkFor(store), heads);
    yield* Effect.addFinalizer(() => Effect.promise(() => drain.flush()));
    return makeServerLayer(port, {
      store,
      auth,
      publicUrl,
      webDist,
      authenticator: panelAuthenticator(store, auth),
      // A database that cannot be reached at start is a defect here, as it is for the panel store.
      ...(Option.isSome(dbUrl) ? { domains: PgDomainStoreLive.pipe(Layer.orDie) } : {}),
    });
  }),
);

if (import.meta.main) {
  BunRuntime.runMain(Layer.launch(ServerLive));
}
