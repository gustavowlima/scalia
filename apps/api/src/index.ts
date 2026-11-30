// The panel process (`bun run start`). It reads its settings from the environment, refuses to start with the cause and the
// fix when a required one is missing, then runs three fibers under one scope: the HTTP server (RPC, auth, the agent
// routes), the scheduled jobs, and the supervisor that ends the process when either fails. SIGTERM and SIGINT interrupt
// the main fiber (BunRuntime.runMain), which closes the server and flushes the audit drain before the process exits.
//
// Transport: the process serves plain HTTP on SCALIA_API_HOST (default 127.0.0.1). The TLS terminator in front of it
// (a reverse proxy) owns the server certificate and the client-certificate check for agents; it sets
// X-Client-Cert-Subject and strips the client's own copy (see agent/route.ts). The process cannot read the peer
// certificate from a Bun request, so it cannot do that check itself.
//
// Before the three fibers start, the preflight (preflight below) reads the telemetry settings (otel.ts) and checks that
// the database has every migration of the folder (db/migrate.ts). A failure is a refusal with its cause and fix, like the
// settings check. Telemetry is optional: unset SCALIA_OTLP_LOGS_ENDPOINT (or leave it empty) and it stays off.

import { BunRuntime, BunServices } from "@effect/platform-bun";
import { SQL } from "bun";
import { eq } from "drizzle-orm";
import { Context, Effect, Fiber, Layer, Predicate } from "effect";
import { FileSystem } from "effect/FileSystem";
import { FetchHttpClient } from "effect/http";
import { initLogger } from "evlog";
import { composeDrains } from "evlog/toolkit";
import { vmDeliveryKeyPostgres } from "@/agent/delivery-key";
import { AgentHub } from "@/agent/hub";
import { certificateIssuerLayer } from "@/agent/issuer";
import { registrationClaimsPostgres } from "@/agent/registration-claims";
import { restoreDriverOnVm } from "@/agent/transport";
import { installAuditDrain } from "@/audit/pipeline";
import { createAuth, makeAuthDb, panelAuthenticator } from "@/auth";
import type { KeyBytes } from "@/crypto/envelope";
import { KeyEncryptionKey } from "@/crypto/kek";
import { scopeKeysPostgres } from "@/crypto/scope-keys";
import { routedRestoreDriver } from "@/databases/agent-restore-driver";
import { BackupFactsRows, backupFactsRowsPostgres } from "@/databases/backup-facts-rows";
import { databaseUrlsFor } from "@/databases/consumer-url";
import { DatabaseRows, databaseRowsPostgres } from "@/databases/database-rows";
import { type BackupHealth, backupAlertJob } from "@/databases/monitor";
import { runDatabaseProvisioning } from "@/databases/provision";
import { runDatabaseRemoval } from "@/databases/remove";
import { makePanelDrizzle, PanelDbLive } from "@/db/client";
import { migrationsFolder, pendingMigrations } from "@/db/migrate";
import { vm } from "@/db/schema";
import { resumeOpenDeploys } from "@/deploy/deploy-run";
import { firewallRowsPostgres } from "@/deploy/firewall-rows";
import { drainableReplicas, moveReplicaProgram } from "@/deploy/replica-move";
import { replicaRowsPostgres } from "@/deploy/replica-rows";
import { replicaSecretsWith } from "@/deploy/replica-secrets";
import { platformFromRecords, ReplicaUnits, replicaDriverWith } from "@/deploy/replica-start";
import { applyLiveFirewalls } from "@/deploy/vm-firewall";
import { AcmeAccountPgLive } from "@/domains/acme-account-pg";
import { renewWithAccount } from "@/domains/acme-account-renewal";
import { acmeHttpGateway } from "@/domains/acme-http";
import { cloudflareDnsProvider } from "@/domains/cloudflare-dns";
import { EdgeStore, edgeRenewalPorts } from "@/domains/edge-routes";
import { issuedCertificates, PgDomainStoreLive } from "@/domains/pg-domain-store";
import { makeEdgeStore } from "@/domains/pg-edge-store";
import { platformCertificatesPg, runPlatformCertificate } from "@/domains/platform-certificate";
import { type CertificateRenewal, renewalJob } from "@/domains/renew";
import { authoritativeTxtResolver } from "@/domains/txt-dns";
import { storeBackupHealth } from "@/jobs/backup-health";
import { certificateRenewalLayer } from "@/jobs/certificate-renewal";
import { type Job, runJobs } from "@/jobs/runner";
import { holdLeadership } from "@/leader";
import { replicaAddressPostgres } from "@/network/replica-address";
import {
  MetricsStore,
  unconfiguredMetricsStore,
  victoriaMetricsStore,
} from "@/observability/metrics-store";
import { createTelemetryDrain, loadTelemetryConfig } from "@/otel";
import { loadIntermediateCa } from "@/pki/ca";
import { createPostgresStore } from "@/rpc/pg-store";
import { PanelStore } from "@/rpc/store";
import { auditSinkFor, makeServerLayer } from "@/server";
import { secretStorageProbe } from "@/storage/secret-probe";
import { VmHostFailed } from "@/vms/actions";

export type Refusal = { readonly cause: string; readonly fix: string };
export type Env = Readonly<Record<string, string | undefined>>;

// The refusal line the process prints on stderr, with the cause and the fix (the entrypoint test reads this format).
export const printRefusal = (refusal: Refusal): void => {
  process.stderr.write(`scalia api: refusing to start: ${refusal.cause}\n  fix: ${refusal.fix}\n`);
};

export type StartupConfig = {
  // Secrets are carried as they were read and never logged: the refusal and the startup lines name only variables.
  readonly dbUrl: string;
  readonly authSecret: string;
  readonly host: string;
  readonly port: number;
  readonly publicUrl: string;
  readonly webDist: string | undefined;
  readonly agentCaCertPath: string;
  readonly agentCaKeyPath: string;
  readonly kekFile: string;
  readonly acmeDirectory: string;
  readonly panelVersion: string;
  // VictoriaMetrics (ADR-034), e.g. http://127.0.0.1:8428. Absent: no metrics are stored and metrics.query says so.
  readonly metricsUrl: string | undefined;
  // The Scalia Postgres image by digest (images/postgres): managed databases run it. Unset: database.create records a database
  // that provisioning then fails with the fix (databases/provision.ts).
  readonly postgresImage: string | undefined;
  // The platform's base domain for automatic subdomains, and the file of the Cloudflare API token that writes its DNS-01 records
  // (spec auto-subdomain). Both set: the panel issues *.<base> and every exposed service gets <service>-<env>-<project>.<base>.
  // cloudflareApi points the adapter elsewhere (the OrbStack stand-in); absent, Cloudflare's API.
  readonly baseDomain: string | undefined;
  readonly cloudflareTokenFile: string | undefined;
  readonly cloudflareApi: string | undefined;
};

// The ACME directory the renewal orders certificates from. Production unless SCALIA_ACME_DIRECTORY names another one.
const DEFAULT_ACME_DIRECTORY = "https://acme-v02.api.letsencrypt.org/directory";

// The settings the process cannot start without. Each missing one is a refusal with the variable that fixes it.
const REQUIRED: ReadonlyArray<readonly [name: string, fix: string]> = [
  ["SCALIA_DB_URL", "Set SCALIA_DB_URL to the Postgres URL of the panel database"],
  [
    "SCALIA_KEK_FILE",
    "Set SCALIA_KEK_FILE to the path of the KEK file that scalia init wrote (mode 0400, owned by the panel's user)",
  ],
  ["BETTER_AUTH_SECRET", "Set BETTER_AUTH_SECRET to a random secret of at least 32 characters"],
  [
    "BETTER_AUTH_URL",
    "Set BETTER_AUTH_URL to the public address of this panel, for example https://panel.example.com",
  ],
  [
    "SCALIA_AGENT_CA_CERT",
    "Set SCALIA_AGENT_CA_CERT to the PEM file of the intermediate agent CA certificate",
  ],
  [
    "SCALIA_AGENT_CA_KEY",
    "Set SCALIA_AGENT_CA_KEY to the PKCS#8 PEM file of the intermediate agent CA key",
  ],
];

// Pure: reads the settings from the environment and lists every refusal, so one start shows them all.
export const readStartupConfig = (
  env: Env,
):
  | { readonly ok: true; readonly value: StartupConfig }
  | { readonly ok: false; readonly refusals: ReadonlyArray<Refusal> } => {
  const refusals: Refusal[] = REQUIRED.filter(([name]) => (env[name] ?? "").trim() === "").map(
    ([name, fix]) => ({ cause: `${name} is not set`, fix }),
  );
  const rawPort = env.SCALIA_API_PORT ?? "8080";
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    refusals.push({
      cause: `SCALIA_API_PORT is "${rawPort}", which is not a port number`,
      fix: "Set SCALIA_API_PORT to a number from 1 to 65535, or unset it for 8080",
    });
  if (refusals.length > 0) return { ok: false, refusals };
  return {
    ok: true,
    value: {
      dbUrl: env.SCALIA_DB_URL ?? "",
      authSecret: env.BETTER_AUTH_SECRET ?? "",
      host: env.SCALIA_API_HOST ?? "127.0.0.1",
      port,
      publicUrl: env.BETTER_AUTH_URL ?? "",
      webDist: env.SCALIA_WEB_DIST || undefined,
      agentCaCertPath: env.SCALIA_AGENT_CA_CERT ?? "",
      agentCaKeyPath: env.SCALIA_AGENT_CA_KEY ?? "",
      kekFile: env.SCALIA_KEK_FILE ?? "",
      acmeDirectory: env.SCALIA_ACME_DIRECTORY || DEFAULT_ACME_DIRECTORY,
      panelVersion: env.SCALIA_PANEL_VERSION ?? "0.0.0",
      metricsUrl: env.SCALIA_METRICS_URL || undefined,
      postgresImage: env.SCALIA_POSTGRES_IMAGE || undefined,
      baseDomain: env.SCALIA_BASE_DOMAIN || undefined,
      cloudflareTokenFile: env.SCALIA_CLOUDFLARE_TOKEN_FILE || undefined,
      cloudflareApi: env.SCALIA_CLOUDFLARE_API || undefined,
    },
  };
};

type TelemetryDrain = Awaited<ReturnType<typeof createTelemetryDrain>>;
export type Preflight = {
  readonly telemetry: TelemetryDrain | null;
  readonly kek: KeyBytes;
  readonly intermediate: Awaited<ReturnType<typeof loadIntermediateCa>>;
};

// Any refusal-shaped error (cause and fix, as TelemetryConfigError and MigrationError carry) keeps its text; anything
// else gets fixed texts, so no raw exception text reaches the operator and no failure leaves without a fix line.
// The type guard checks that cause and fix are strings: a missing field never prints as "undefined".
const refusalOf = (error: unknown): Refusal => {
  if (Predicate.isObject(error) && Predicate.isString(error.cause) && Predicate.isString(error.fix))
    return { cause: error.cause, fix: error.fix };
  return {
    cause: "the panel did not start: a startup check failed without a stated cause",
    fix: "Check the panel settings and the database connection, then start the panel again",
  };
};

export const withoutPem = (text: string): string =>
  text.replace(/-----BEGIN [A-Z ]+-----[\s\S]*?(-----END [A-Z ]+-----|$)/g, "[PEM block left out]");

// The agent CA files (T020), read and parsed at start. The raw error is logged; the refusal names the settings that fix it.
export const AGENT_CA_REFUSAL: Refusal = {
  cause: "the agent CA certificate or key does not load",
  fix: "Set SCALIA_AGENT_CA_CERT and SCALIA_AGENT_CA_KEY to the PEM certificate and the PKCS#8 PEM key of the intermediate agent CA",
};
const loadAgentCa = (config: StartupConfig) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem;
    const caCert = yield* fs.readFileString(config.agentCaCertPath);
    const caKey = yield* fs.readFileString(config.agentCaKeyPath);
    return yield* Effect.tryPromise({
      try: () => loadIntermediateCa(caCert, caKey),
      catch: (error) => error,
    });
  }).pipe(
    // A parser error can quote what it read: any PEM block in the text is left out, so no key material reaches the log.
    Effect.tapError((error) =>
      Effect.logError(`the agent CA files do not load: ${withoutPem(String(error))}`),
    ),
    Effect.mapError((): Refusal => AGENT_CA_REFUSAL),
  );

// The startup checks that need I/O, in order: the telemetry settings, the agent CA files, the KEK file, then the schema.
// The first failure is the refusal. The KEK layer is built here, so a missing or unsafe KEK file stops the start before the
// server exists.
export const preflight = (config: StartupConfig, env: Env) =>
  Effect.gen(function* () {
    const telemetryConfig = yield* Effect.tryPromise({
      try: () => loadTelemetryConfig(env),
      catch: refusalOf,
    });
    const telemetry =
      telemetryConfig === null
        ? null
        : yield* Effect.tryPromise({
            try: () => createTelemetryDrain(telemetryConfig, config.panelVersion),
            catch: refusalOf,
          });
    const intermediate = yield* loadAgentCa(config);
    const kek = yield* KeyEncryptionKey.pipe(
      Effect.provide(KeyEncryptionKey.fromFile(config.kekFile)),
      Effect.mapError(refusalOf),
    );
    const folder = yield* migrationsFolder;
    const pending = yield* pendingMigrations(folder).pipe(Effect.mapError(refusalOf));
    if (pending.length > 0)
      return yield* Effect.fail<Refusal>({
        cause: `${pending.length} migration(s) are not applied to the panel database, the first is ${pending[0]}`,
        fix: "Run `bun run db:migrate` in apps/api with SCALIA_DB_URL set, then start the panel again",
      });
    return { telemetry, kek: kek.key, intermediate } satisfies Preflight;
  });

// The process. Every failure here is a startup or runtime failure with its own message; the caller prints it.
// The hub is built once (Layer.build) and handed to the server, the restore driver factory and the jobs, so all of them
// see the same agent channels. The telemetry drain, when on, is added beside the audit drain (see below).
export const runPanel = (config: StartupConfig, checks: Preflight) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { telemetry, kek, intermediate } = checks;
      // One active panel at a time (spec panel-leader): nothing below runs until this panel holds the leader lock, and the
      // watch fails the process when the lock's session ends.
      // Losing the lock ends the process at once: a graceful stop waits for the open connections (agent links, keep-alives)
      // and would keep this panel serving without the lock.
      const leadership = (yield* holdLeadership(new SQL(config.dbUrl))).pipe(
        Effect.catch((lost) =>
          Effect.logError(
            `${lost.cause}. This panel stops; systemd starts it again to wait for the lock`,
          ).pipe(Effect.andThen(Effect.sync(() => process.exit(1)))),
        ),
      );

      const store = createPostgresStore();
      const storeLayer = Layer.succeed(PanelStore, store);
      // The chains continue from the stored heads, so a restart does not break them (audit/pipeline.ts).
      const heads = yield* Effect.promise(() => store.auditChain.heads());
      const drain = installAuditDrain(auditSinkFor(store), heads);
      yield* Effect.addFinalizer(() => Effect.promise(() => drain.flush()));
      // installAuditDrain sets the global logger drain. The OTLP drain is added beside it, so each event reaches both.
      if (telemetry !== null) initLogger({ drain: composeDrains([drain, telemetry]) });

      const auth = createAuth({
        db: makeAuthDb(config.dbUrl),
        secret: config.authSecret,
        baseURL: config.publicUrl,
      });

      const hubContext = yield* Layer.build(AgentHub.layer);
      const hub = Context.get(hubContext, AgentHub);
      const hubLayer = Layer.succeed(AgentHub, hub);
      // The replica create path of a deploy (deploy/replica-start.ts). The unit is rendered by renderReplicaUnit from the
      // recorded platform values (spec 003); a replica whose values are missing is refused by name after its placement and
      // address are recorded.
      const replicaLayers = Layer.mergeAll(
        replicaAddressPostgres,
        replicaRowsPostgres,
        firewallRowsPostgres,
      ).pipe(Layer.provide(PanelDbLive), Layer.orDie);
      // The edges of the organization, for the traffic step of an exposed service (deploy/traffic.ts).
      const panelDb = yield* makePanelDrizzle;
      const edgeStore = makeEdgeStore(
        panelDb,
        config.baseDomain === undefined ? {} : { base: config.baseDomain },
      );
      // The data key of each secret scope, wrapped by the KEK the preflight loaded (ADR-019, T054).
      const secretKeys = scopeKeysPostgres(panelDb, kek);
      // A replica's secrets are sealed to the delivery key its VM registered (T056).
      const deliveryKeyOf = (vmId: string) =>
        panelDb
          .select({ key: vm.deliveryPublicKey })
          .from(vm)
          .where(eq(vm.id, vmId))
          .pipe(
            Effect.map((rows) => rows[0]?.key ?? null),
            Effect.orDie,
          );
      const replicaContext = yield* Layer.build(
        Layer.mergeAll(
          storeLayer,
          hubLayer,
          replicaLayers,
          ReplicaUnits.from(platformFromRecords),
          Layer.succeed(EdgeStore, edgeStore),
          replicaSecretsWith({
            store,
            keys: secretKeys,
            deliveryKeyOf,
            // DATABASE_URL of a database the service consumes (FR-027).
            linkedFor: databaseUrlsFor(panelDb, store, secretKeys),
          }),
        ),
      );

      // The first certificate of a domain, started when the domain is verified (domain.verify): the same renewal as the daily
      // job, for a domain with no certificate yet. A failure is logged with its fix, and the daily job tries again.
      const issueFirstCertificate = (host: string) =>
        renewWithAccount({
          directoryUrl: config.acmeDirectory,
          kek,
          gateway: (accountKeyPem) =>
            acmeHttpGateway({ directoryUrl: config.acmeDirectory, accountKeyPem }),
          ...edgeRenewalPorts(host, { store: edgeStore, hub }),
        })({ id: host, hostname: host, expiresAt: null }).pipe(
          Effect.provide(Layer.mergeAll(AcmeAccountPgLive, PgDomainStoreLive).pipe(Layer.orDie)),
          Effect.catch((failure) =>
            Effect.logWarning(
              `first certificate of ${host} failed: ${failure.cause}. Fix: ${failure.fix}. The daily job tries it again`,
            ),
          ),
          Effect.asVoid,
        );

      // The metrics store (ADR-034, T079): VictoriaMetrics when configured, else the store that refuses queries with the fix.
      // The replica driver of deploys, shared by the RPC handlers and the resume of deploys a restart left open (T044).
      const replicaDriver = replicaDriverWith(replicaContext);
      const metrics =
        config.metricsUrl === undefined
          ? unconfiguredMetricsStore
          : yield* MetricsStore.pipe(Effect.provide(victoriaMetricsStore(config.metricsUrl)));

      // The rows that keep the backup facts the agents report (spec 005-database-backup-reliability).
      const backupFacts = yield* BackupFactsRows.pipe(
        Effect.provide(backupFactsRowsPostgres.pipe(Layer.provide(PanelDbLive), Layer.orDie)),
      );

      const server = makeServerLayer(config.port, {
        backupFacts,
        replicas: replicaDriver,
        issue: issueFirstCertificate,
        metrics,
        keys: secretKeys,
        // A drain moves each replica the way a deploy creates it, then stops the source copy (T074).
        replicaMove: (move) =>
          moveReplicaProgram(move.replicaId, move.toVmId).pipe(
            Effect.provideContext(replicaContext),
            Effect.mapError((error) => new VmHostFailed({ cause: error.cause, fix: error.fix })),
          ),
        drainReplicas: drainableReplicas.pipe(Effect.provideContext(replicaContext)),
        storage: secretStorageProbe(store, secretKeys),
        // A restore drives the VM its database runs on (T068).
        restore: routedRestoreDriver(async (instanceId) => {
          const restore = await store.restores.get(instanceId);
          const placement =
            restore === undefined
              ? undefined
              : await Effect.runPromise(
                  Effect.gen(function* () {
                    return yield* (yield* DatabaseRows).placement(restore.databaseId);
                  }).pipe(
                    Effect.provide(
                      databaseRowsPostgres.pipe(Layer.provide(PanelDbLive), Layer.orDie),
                    ),
                  ),
                );
          if (restore === undefined || placement?.vmId == null)
            throw new Error(
              `restore ${instanceId} has no database on a VM; a database is restored on the VM it was provisioned on`,
            );
          return Effect.runPromise(
            restoreDriverOnVm({ vmId: placement.vmId, source: restore.databaseId }).pipe(
              Effect.provide(hubLayer),
            ),
          );
        }),
        store,
        auth,
        publicUrl: config.publicUrl,
        webDist: config.webDist,
        hostname: config.host,
        authenticator: panelAuthenticator(store, auth),
        agent: {
          hub: hubLayer,
          issuer: certificateIssuerLayer(intermediate).pipe(
            Layer.provide(Layer.mergeAll(storeLayer, hubLayer)),
          ),
          store,
          panelVersion: config.panelVersion,
          // A database failure while claiming becomes a defect: the registration fails and nothing is half-claimed.
          claims: registrationClaimsPostgres.pipe(Layer.provide(PanelDbLive), Layer.orDie),
          deliveryKey: vmDeliveryKeyPostgres.pipe(Layer.provide(PanelDbLive), Layer.orDie),
          // An edge VM registered: every ruleset that names the edges is re-sent (spec vm-firewall-ruleset, FR-004). A refusal is
          // logged with its fix; the registration stands, and the next placement or stop sends the ruleset again.
          onEdgeRegistered: () =>
            applyLiveFirewalls.pipe(
              Effect.provideContext(replicaContext),
              Effect.catch((failure) =>
                Effect.logWarning(
                  `the firewall of a VM was not re-applied after an edge registered: ${failure.cause}. Fix: ${failure.fix}`,
                ),
              ),
            ),
        },
      });

      const all: ReadonlyArray<Job<BackupHealth | CertificateRenewal>> = [
        backupAlertJob(),
        renewalJob(),
      ];
      const jobs = runJobs(all).pipe(
        Effect.provide(
          Layer.mergeAll(
            storeBackupHealth().pipe(Layer.provide(storeLayer)),
            certificateRenewalLayer({
              certificates: issuedCertificates(panelDb),
              // The renewal signs with the ACME account key from the store, sealed under the KEK (domains/acme-account*.ts),
              // and writes the domain's status and certificate through the DomainStore (domains/acme-account-renewal.ts).
              renewOne: (certificate) =>
                renewWithAccount({
                  directoryUrl: config.acmeDirectory,
                  kek,
                  gateway: (accountKeyPem) =>
                    acmeHttpGateway({ directoryUrl: config.acmeDirectory, accountKeyPem }),
                  // The edges of the domain's organization, their routes and their installs (domains/edge-routes.ts, T043).
                  ...edgeRenewalPorts(certificate.hostname, { store: edgeStore, hub }),
                })(certificate).pipe(
                  // A database failure in a status or certificate write is a defect: the renewal is retried on the next run.
                  Effect.provide(
                    Layer.mergeAll(AcmeAccountPgLive, PgDomainStoreLive).pipe(Layer.orDie),
                  ),
                ),
            }),
          ),
        ),
      );

      // Supervisor: the three fibers belong to this scope. A failure in any of them fails the process, and the
      // interruption of the main fiber (SIGTERM) interrupts all of them before the drain is flushed.
      const serverFiber = yield* Effect.forkScoped(Layer.launch(server));
      const jobsFiber = yield* Effect.forkScoped(jobs);
      // Deploys the previous run stopped in the middle continue from their stored phase.
      yield* Effect.forkScoped(resumeOpenDeploys(store, replicaDriver));
      // Databases database.create recorded are provisioned on a worker VM (T067).
      yield* Effect.forkScoped(
        runDatabaseProvisioning({
          store,
          keys: secretKeys,
          deliveryKeyOf,
          image: config.postgresImage,
        }).pipe(
          Effect.provideContext(replicaContext),
          Effect.provide(databaseRowsPostgres.pipe(Layer.provide(PanelDbLive), Layer.orDie)),
        ),
      );
      // The platform's wildcard *.<base> for the automatic subdomains (spec auto-subdomain), through DNS-01 on Cloudflare. The token
      // is read from its file here and handed only to the DNS adapter.
      const base = config.baseDomain;
      const tokenFile = config.cloudflareTokenFile;
      // An unreadable token file does not stop the panel: it serves without the wildcard, and the log names the cause and the fix.
      const token =
        base === undefined || tokenFile === undefined
          ? undefined
          : yield* (yield* FileSystem).readFileString(tokenFile).pipe(
              Effect.map((text) => text.trim()),
              Effect.catch((error) =>
                Effect.logError(
                  `the Cloudflare token file ${tokenFile} cannot be read: ${error.message}. Fix: give the panel's user read access to it (mode 0400), then restart the panel; automatic subdomains have no certificate until then`,
                ).pipe(Effect.as(undefined)),
              ),
            );
      if (base !== undefined && token !== undefined) {
        const provider = yield* cloudflareDnsProvider({
          token,
          ...(config.cloudflareApi === undefined ? {} : { api: config.cloudflareApi }),
        }).pipe(Effect.provide(FetchHttpClient.layer));
        yield* Effect.forkScoped(
          runPlatformCertificate({
            base,
            directoryUrl: config.acmeDirectory,
            kek,
            gateway: (accountKeyPem) =>
              acmeHttpGateway({ directoryUrl: config.acmeDirectory, accountKeyPem }),
            provider,
            resolver: authoritativeTxtResolver,
            store: platformCertificatesPg(panelDb),
            edges: { store: edgeStore, hub },
          }).pipe(Effect.provide(AcmeAccountPgLive.pipe(Layer.orDie))),
        );
      }
      // Databases database.delete marked are taken off their VM, then removed (spec database-delete).
      yield* Effect.forkScoped(
        runDatabaseRemoval().pipe(
          Effect.provideContext(replicaContext),
          Effect.provide(databaseRowsPostgres.pipe(Layer.provide(PanelDbLive), Layer.orDie)),
        ),
      );
      yield* Effect.all([Fiber.join(serverFiber), Fiber.join(jobsFiber), leadership], {
        concurrency: "unbounded",
        discard: true,
      });
    }),
  ).pipe(Effect.provide(Layer.mergeAll(BunServices.layer, PanelDbLive)));

// Preflight, then the panel. A refusal is printed in the settings format and the process exits with 1.
const startPanel = (config: StartupConfig) =>
  preflight(config, process.env).pipe(
    Effect.provide(Layer.mergeAll(BunServices.layer, PanelDbLive)),
    Effect.matchEffect({
      // The error union includes the layer build (the database settings); refusalOf names each one with its fix.
      onFailure: (error) =>
        Effect.sync(() => {
          printRefusal(refusalOf(error));
          process.exit(1);
        }),
      onSuccess: (checks) => runPanel(config, checks),
    }),
  );

if (import.meta.main) {
  const read = readStartupConfig(process.env);
  if (!read.ok) {
    for (const refusal of read.refusals) printRefusal(refusal);
    process.exitCode = 1;
  } else {
    BunRuntime.runMain(startPanel(read.value));
  }
}
