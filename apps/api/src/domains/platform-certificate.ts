// The platform's automatic subdomains (spec auto-subdomain, FR-030 of spec 001, T043): one wildcard certificate *.<base>,
// issued by the panel through DNS-01 and installed on every edge, and one host per exposed service under it.
import { Conflict } from "@scalia/contracts";
import { eq } from "drizzle-orm";
import { Clock, Effect, Schedule } from "effect";
import { edgeConfig } from "@/agent/edge-challenge";
import { AgentHub } from "@/agent/hub";
import { makeAgentTransport } from "@/agent/transport";
import { type KeyBytes, unwrapDek } from "@/crypto/envelope";
import type { makePanelDrizzle } from "@/db/client";
import * as schema from "@/db/schema";
import {
  type AcmeFailure,
  AcmeGateway,
  type AcmeGatewayShape,
  type IssuedCertificate,
  issueCertificate,
  onHost,
} from "@/domains/acme";
import { type AcmeAccountStore, ensureAccountKey } from "@/domains/acme-account";
import {
  DEFAULT_PROPAGATION,
  type DnsProviderShape,
  dnsPresenter,
  type InstalledCertificate,
  installOnEdges,
} from "@/domains/auto";
import type { TxtResolverShape } from "@/domains/custom";
import {
  certificateFilesFor,
  EDGE_ADMIN_LISTEN,
  type EdgeServices,
  EdgeStore,
  planOrg,
} from "@/domains/edge-routes";

type Db = Effect.Success<typeof makePanelDrizzle>;

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

// The wildcard the platform holds for a base domain.
export const wildcardHostFor = (base: string): string => `*.${base}`;

// The automatic host of a service: <service>-<environment>-<project slug>.<base>, lowercased. One label, so the wildcard covers
// it; a label that is longer than 63 characters or holds another character than a-z, 0-9 and "-" has no automatic host.
export const autoHostFor = (
  base: string,
  names: { readonly service: string; readonly environment: string; readonly project: string },
): string | undefined => {
  const label = `${names.service}-${names.environment}-${names.project}`.toLowerCase();
  return LABEL.test(label) ? `${label}.${base}` : undefined;
};

// The wildcard is renewed once 30 days or less remain (Let's Encrypt certificates last 90).
export const RENEW_WITHIN_MS = 30 * 24 * 60 * 60 * 1000;

// The stored wildcard: its version and expiry. Null until the first issuance was installed everywhere.
export type PlatformCertificatesShape = {
  readonly get: (
    host: string,
  ) => Effect.Effect<{ readonly version: number; readonly expiresAt: Date } | null>;
  // Written only after every planned edge installed it (FR-002).
  readonly save: (host: string, issued: IssuedCertificate, version: number) => Effect.Effect<void>;
};

export const platformCertificatesPg = (db: Db): PlatformCertificatesShape => ({
  get: (host) =>
    db
      .select({
        version: schema.platformCertificate.version,
        expiresAt: schema.platformCertificate.expiresAt,
      })
      .from(schema.platformCertificate)
      .where(eq(schema.platformCertificate.host, host))
      .pipe(
        Effect.map((rows) => rows[0] ?? null),
        Effect.orDie,
      ),
  save: (host, issued, version) => {
    const fields = {
      certItems: [...issued.items],
      certWrappedDek: issued.wrappedDek,
      version,
      expiresAt: issued.notAfter,
      updatedAt: new Date(),
    };
    return db
      .insert(schema.platformCertificate)
      .values({ host, ...fields })
      .onConflictDoUpdate({ target: schema.platformCertificate.host, set: fields })
      .pipe(Effect.orDie, Effect.asVoid);
  },
});

export type PlatformIssueInput = {
  readonly base: string;
  readonly directoryUrl: string;
  readonly kek: KeyBytes;
  readonly gateway: (accountKeyPem: string) => Effect.Effect<AcmeGatewayShape, AcmeFailure>;
  readonly provider: DnsProviderShape;
  readonly resolver: TxtResolverShape;
  readonly propagation?: Schedule.Schedule<unknown>;
  readonly store: PlatformCertificatesShape;
  readonly edges: EdgeServices;
};

const failure = (error: { readonly cause: string; readonly fix: string }) =>
  new Conflict({ cause: error.cause, fix: error.fix });

// Installs the wildcard on one organization's reachable edges: the agent opens its bundle and writes the pair, then the edge's
// whole config is reloaded with that organization's routes and its stored pairs plus the wildcard.
const installForOrg = (
  orgId: string,
  issued: IssuedCertificate,
  certificate: InstalledCertificate,
  dek: KeyBytes,
  services: EdgeServices,
) =>
  Effect.gen(function* () {
    const plan = yield* planOrg(orgId).pipe(Effect.provideService(EdgeStore, services.store));
    yield* installOnEdges({
      issued,
      certificate,
      edges: plan.edges,
      dek,
      install: (edgeId, bundle, installed) =>
        Effect.gen(function* () {
          const send = yield* makeAgentTransport(edgeId);
          const installedReply = yield* send({
            op: "certificate.install",
            host: installed.host,
            version: installed.version,
            bundle,
          });
          if (!installedReply.ok)
            return yield* new Conflict({
              cause: `edge ${edgeId} refused the wildcard: ${installedReply.cause}`,
              fix: "Check the edge's delivery key, then the panel installs the wildcard again",
            });
          const config = yield* edgeConfig({
            edgeId,
            adminListen: EDGE_ADMIN_LISTEN,
            routes: plan.routes,
            challenges: [],
            certificates: certificateFilesFor([...plan.certificates, installed.host]),
          });
          const reloaded = yield* send({ op: "caddy.reload", config });
          if (!reloaded.ok)
            return yield* new Conflict({
              cause: `edge ${edgeId} refused the reload with the wildcard: ${reloaded.cause}`,
              fix: "Read the edge's agent log, then the panel installs the wildcard again",
            });
        }).pipe(Effect.provideService(AgentHub, services.hub)),
    });
  });

// One round (FR-001, FR-002): kept while more than 30 days remain; otherwise issued through DNS-01 with the panel's ACME account,
// installed on every organization's reachable edges, then stored. Any refusal fails the round with its cause and fix, and
// nothing is stored, so the next round starts again.
export const renewPlatformCertificate = (
  input: PlatformIssueInput,
): Effect.Effect<"kept" | "issued", Conflict, AcmeAccountStore> =>
  Effect.gen(function* () {
    const wildcard = wildcardHostFor(input.base);
    const now = yield* Clock.currentTimeMillis;
    const stored = yield* input.store.get(wildcard);
    if (stored !== null && stored.expiresAt.getTime() - now > RENEW_WITHIN_MS) return "kept";
    const account = yield* ensureAccountKey({ directoryUrl: input.directoryUrl, kek: input.kek });
    const gateway = yield* input.gateway(account.pem);
    const version = now;
    const issued = yield* issueCertificate({
      identifiers: [wildcard],
      presenter: dnsPresenter({
        provider: input.provider,
        resolver: input.resolver,
        propagation: input.propagation ?? DEFAULT_PROPAGATION,
      }),
      kek: input.kek,
      binding: `tls:${wildcard}`,
      version,
    }).pipe(Effect.provideService(AcmeGateway, AcmeGateway.of(gateway)));
    const dek = yield* onHost(
      () => unwrapDek(input.kek, issued.wrappedDek),
      "unwrapping the certificate key",
    );
    const orgs = yield* input.edges.store.edgeOrgs;
    yield* Effect.forEach(
      orgs,
      (orgId) => installForOrg(orgId, issued, { host: wildcard, version }, dek, input.edges),
      { discard: true },
    );
    yield* input.store.save(wildcard, issued, version);
    return "issued" as const;
  }).pipe(Effect.mapError(failure));

// The renewal loop, forked at start (FR-001): a round now, then every 12 hours. A failed round is logged with its cause and fix.
export const runPlatformCertificate = (
  input: PlatformIssueInput,
  every: Schedule.Schedule<unknown> = Schedule.spaced("12 hours"),
) =>
  renewPlatformCertificate(input).pipe(
    Effect.tap((outcome) =>
      outcome === "issued"
        ? Effect.logInfo(
            `the platform certificate ${wildcardHostFor(input.base)} was issued and installed on the edges`,
          )
        : Effect.void,
    ),
    Effect.catch((error) =>
      Effect.logWarning(
        `the platform certificate was not renewed: ${error.cause}. Fix: ${error.fix}`,
      ),
    ),
    // A defect (a failed write) is logged too: a round must never end silently, and the next round tries again.
    Effect.catchDefect((defect) =>
      Effect.logError(
        `the platform certificate round failed: ${String(defect)}. The next round tries again`,
      ),
    ),
    Effect.repeat(every),
    Effect.asVoid,
  );
