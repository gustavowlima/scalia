// Postgres EdgeStore (T043): the reads the edge source needs (domains/edge-routes.ts). It is a new file on purpose: the Store
// port of rpc/store.ts has no edge reads, and rpc/pg-store.ts is the RPC adapter. Reads only; the writes that feed these
// columns are written by their own paths: last_seen_at (agent/contact.ts), delivery_public_key (agent/delivery-key.ts),
// replica.ip (network/replica-address.ts, not yet called) and the certificate columns (domains/pg-domain-store.ts).
import { HealthCheck } from "@scalia/contracts";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { Effect, Option, Schema } from "effect";
import type { makePanelDrizzle } from "@/db/client";
import * as schema from "@/db/schema";
import type { EdgeStoreShape, EdgeVm, HostTarget } from "@/domains/edge-routes";
import { autoHostFor, wildcardHostFor } from "@/domains/platform-certificate";

type Db = Effect.Success<typeof makePanelDrizzle>;

const decodeRoles = Schema.decodeUnknownOption(Schema.Array(Schema.String));
const decodeHealth = Schema.decodeUnknownOption(HealthCheck);

// The statuses in which a domain's stored pair is on its edges. A renewal in flight or a failed one keeps the pair the edges
// serve: saveCertificate writes the pair only after every planned edge confirmed it (domains/acme-account-renewal.ts).
const SERVING = new Set(["active", "renewing", "renewal_failed"]);

// The domain rows of one organization, each with the service it routes to. A domain of an organization-scoped service belongs
// to that organization; a domain of a project-scoped service belongs to the organization of its project.
// ponytail: reads every domain and filters by organization here; an index on the scope when the table grows.
const domainsOfOrg = (db: Db, orgId: string) =>
  Effect.gen(function* () {
    const projects = yield* db
      .select({ id: schema.project.id })
      .from(schema.project)
      .where(eq(schema.project.orgId, orgId));
    const projectIds = new Set(projects.map((project) => project.id));
    const rows = yield* db
      .select({
        host: schema.domain.host,
        status: schema.domain.status,
        certItems: schema.domain.certItems,
        certWrappedDek: schema.domain.certWrappedDek,
        serviceId: schema.service.id,
        scopeType: schema.service.scopeType,
        scopeId: schema.service.scopeId,
        port: schema.service.port,
        healthCheck: schema.service.healthCheck,
      })
      .from(schema.domain)
      .innerJoin(schema.service, eq(schema.domain.serviceId, schema.service.id));
    return rows.filter((row) =>
      row.scopeType === "organization" ? row.scopeId === orgId : projectIds.has(row.scopeId),
    );
  });

// base: the platform's base domain (spec auto-subdomain); absent, no automatic host is made and no wildcard is loaded.
export const makeEdgeStore = (
  db: Db,
  options: { readonly base?: string } = {},
): EdgeStoreShape => ({
  orgOf: (host) =>
    Effect.gen(function* () {
      const [row] = yield* db
        .select({ scopeType: schema.service.scopeType, scopeId: schema.service.scopeId })
        .from(schema.domain)
        .innerJoin(schema.service, eq(schema.domain.serviceId, schema.service.id))
        .where(eq(schema.domain.host, host))
        .limit(1);
      if (row === undefined) return null;
      // An organization scope names the organization; a project scope goes through the project row.
      if (row.scopeType === "organization") return row.scopeId;
      const [project] = yield* db
        .select({ orgId: schema.project.orgId })
        .from(schema.project)
        .where(eq(schema.project.id, row.scopeId))
        .limit(1);
      return project?.orgId ?? null;
    }).pipe(Effect.orDie),

  vmsOf: (orgId) =>
    db
      .select()
      .from(schema.vm)
      .where(eq(schema.vm.orgId, orgId))
      .pipe(
        Effect.map((rows) =>
          rows.map(
            (row): EdgeVm => ({
              id: row.id,
              name: row.name,
              // A roles value that is not a list of strings is a corrupt row: it counts as a VM with no roles, so it is no edge.
              roles: Option.getOrElse(decodeRoles(row.roles), (): ReadonlyArray<string> => []),
              state: row.state,
              lastSeenAt: row.lastSeenAt?.getTime() ?? null,
              deliveryPublicKey: row.deliveryPublicKey,
            }),
          ),
        ),
        Effect.orDie,
      ),

  // Every host of the organization that has a service: the edge source routes the ones with an address (edge-routes.ts).
  hostTargetsOf: (orgId) =>
    Effect.gen(function* () {
      const mine = yield* domainsOfOrg(db, orgId);
      // Bug edge-stale-upstreams: only running replicas of the serving release are routed. While a deploy shifts traffic, the
      // deploying release serves once one of its replicas runs (the superseded replicas stop right after, with no second
      // reload); otherwise the live release does. Stopped rows keep their address, which later replicas reuse.
      const addresses = yield* db
        .select({
          serviceId: schema.release.serviceId,
          releaseStatus: schema.release.status,
          ip: schema.replica.ip,
        })
        .from(schema.replica)
        .innerJoin(schema.release, eq(schema.replica.releaseId, schema.release.id))
        .where(
          and(
            isNotNull(schema.replica.ip),
            eq(schema.replica.status, "running"),
            inArray(schema.release.status, ["deploying", "live"]),
          ),
        );
      const shifting = new Set(
        addresses.filter((row) => row.releaseStatus === "deploying").map((row) => row.serviceId),
      );
      const ipsOf = new Map<string, string[]>();
      for (const address of addresses) {
        if (address.ip === null) continue;
        const serving = shifting.has(address.serviceId) ? "deploying" : "live";
        if (address.releaseStatus !== serving) continue;
        ipsOf.set(address.serviceId, [...(ipsOf.get(address.serviceId) ?? []), address.ip]);
      }
      return mine.map(
        (row): HostTarget => ({
          host: row.host,
          serviceId: row.serviceId,
          port: row.port,
          health: Option.getOrNull(decodeHealth(row.healthCheck)),
          ips: ipsOf.get(row.serviceId) ?? [],
        }),
      );
    }).pipe(Effect.orDie),

  // The hosts of the organization whose stored pair is on its edges: a serving status and the sealed material present. A
  // domain with no stored pair (its first install has not run) is left out, so the edges' reload does not load a file they lack.
  certificateHostsOf: (orgId) =>
    Effect.gen(function* () {
      const own = (yield* domainsOfOrg(db, orgId))
        .filter(
          (row) => SERVING.has(row.status) && row.certItems !== null && row.certWrappedDek !== null,
        )
        .map((row) => row.host);
      if (options.base === undefined) return own;
      const wildcard = wildcardHostFor(options.base);
      const stored = yield* db
        .select({ host: schema.platformCertificate.host })
        .from(schema.platformCertificate)
        .where(eq(schema.platformCertificate.host, wildcard));
      return stored.length === 0 ? own : [...own, wildcard];
    }).pipe(Effect.orDie),

  edgeOrgs: db
    .selectDistinct({ orgId: schema.vm.orgId })
    .from(schema.vm)
    .where(sql`${schema.vm.roles} \? 'edge'`)
    .pipe(
      Effect.map((rows) => rows.map((row) => row.orgId)),
      Effect.orDie,
    ),

  ensureAutoHost: (serviceId) =>
    Effect.gen(function* () {
      const base = options.base;
      if (base === undefined) return null;
      const [row] = yield* db
        .select({
          service: schema.service.name,
          exposed: schema.service.exposed,
          environment: schema.environment.name,
          project: schema.project.slug,
        })
        .from(schema.service)
        .innerJoin(schema.environment, eq(schema.service.envId, schema.environment.id))
        .innerJoin(schema.project, eq(schema.environment.projectId, schema.project.id))
        .where(eq(schema.service.id, serviceId));
      if (row === undefined || row.exposed !== true || row.service === null) return null;
      const host = autoHostFor(base, { ...row, service: row.service });
      if (host === undefined) return null;
      // An automatic host needs no verification: the platform owns the base. Its certificate is the wildcard, so its own
      // certificate columns stay empty. A row that exists is kept as it is.
      yield* db
        .insert(schema.domain)
        .values({
          serviceId,
          host,
          kind: "auto",
          verificationToken: crypto.randomUUID(),
          status: "active",
        })
        .onConflictDoNothing({ target: schema.domain.host });
      return host;
    }).pipe(Effect.orDie),
});
