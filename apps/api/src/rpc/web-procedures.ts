// Procedures the 002-web panel adds on top of the v1 set: the database backup schedule and recovery window, the Dashboard
// summary, the paged audit trail and the server-scope metrics. handlers.ts registers them with one spread.
import { Conflict, type PanelRpcs, ValidationError } from "@scalia/contracts";
import { Effect } from "effect";
import type { RpcGroup } from "effect/rpc";
import { localAuditActions as localActions } from "@/audit/actions";
import { pageAuditTrail, toAuditEvent } from "@/audit/query";
import { recordSuccess } from "@/audit/record";
import { backupStorageOf } from "@/databases/backup-storage";
import {
  type MetricsStoreShape,
  seriesQuery,
  serviceSelector,
  stepFor,
  vmSelector,
} from "@/observability/metrics-store";
import { buildMetricsQuery } from "@/observability/query";
import {
  authorizeCall,
  deny,
  environmentTarget,
  listAccess,
  panelAction,
  readAccess,
  required,
  serviceTarget,
  subject,
  toRefusal,
  windowQuery,
} from "@/rpc/access";
import { NotImplemented } from "@/rpc/errors";
import type { AuthenticatorShape } from "@/rpc/ports";
import { callerOf } from "@/rpc/ports";
import type { DatabaseRecord, ServiceRecord, Store } from "@/rpc/store";

type WebTag =
  | "database.list"
  | "database.update"
  | "database.recoveryWindow"
  | "org.summary"
  | "audit.page"
  | "metrics.query";
type WebHandlers = Pick<RpcGroup.HandlersFrom<PanelRpcs>, WebTag>;

const MAX_EXPIRY_DAYS = 365;

// The contract's DatabaseSummary as the store holds it: optional fields become null, backup and tunnel carry the defaults.
const summaryOf = (record: DatabaseRecord) => ({
  id: record.id,
  envId: record.envId,
  version: record.version,
  sizeClass: record.sizeClass,
  storageId: record.storageId,
  status: record.status,
  lastBackupAt: record.lastBackupAt ?? null,
  walLagS: record.walLagS ?? null,
  backup: record.backup ?? { fullEvery: "daily" as const, expireAfterDays: 14 },
  tunnel: record.tunnel ?? false,
  consumers: [...(record.consumers ?? [])],
});

// The project a service belongs to, or undefined when the service or its environment is unknown.
const projectOfService = async (store: Store, serviceId: string): Promise<string | undefined> => {
  const service = await store.services.get(serviceId);
  if (service?.envId === undefined) return undefined;
  return (await store.environments.get(service.envId))?.projectId;
};

// The Dashboard counts (FR-031). Derived from the stored records only: "healthy" is a service whose live release
// serves traffic; "alerts" counts services whose newest release failed and VMs that need attention. The monitors feed
// more later.
const NEEDS_ATTENTION = new Set(["unreachable", "drift"]);

// `satisfies` keeps each handler's own Effect type (R = never) while still typing its payload from the contract.
// The fixed ranges of the server charts (MetricsServerQueryRequest).
const SERVER_RANGE_MS = {
  "1h": 3_600_000,
  "24h": 86_400_000,
  "7d": 7 * 86_400_000,
  "30d": 30 * 86_400_000,
} as const;

export const webProcedures = (
  store: Store,
  authenticator: AuthenticatorShape,
  metrics: MetricsStoreShape,
) =>
  ({
    // The databases of an environment, each with its backup storage's last test (S13 "storage unreachable").
    "database.list": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const ancestry = yield* Effect.promise(() => environmentTarget(store, payload.envId));
        yield* listAccess(
          store,
          principal,
          "database.list",
          ancestry,
          "environment",
          payload.envId,
        );
        const databases = yield* Effect.promise(() => store.databases.list(payload.envId));
        return yield* Effect.promise(() =>
          Promise.all(
            databases.map(async (database) => {
              const backupStorage = await backupStorageOf(store, database.storageId);
              return { ...summaryOf(database), ...(backupStorage && { backupStorage }) };
            }),
          ),
        );
      }),
    "database.update": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const database = yield* required(
          "database",
          payload.id,
          () => store.databases.get(payload.id),
          "Check the database id, or create the database first",
        );
        const target = { type: "database", id: database.id };
        const ancestry = yield* Effect.promise(() => environmentTarget(store, database.envId));
        yield* authorizeCall(
          store,
          principal,
          "database.update",
          ancestry,
          localActions.databaseUpdate,
          target,
        );
        const expiry = payload.backup?.expireAfterDays;
        if (expiry !== undefined && (expiry < 1 || expiry > MAX_EXPIRY_DAYS)) {
          return yield* deny(
            principal,
            localActions.databaseUpdate,
            ancestry.orgId,
            target,
            new ValidationError({
              field: "backup.expireAfterDays",
              cause: `expiry ${expiry} days is outside 1 to ${MAX_EXPIRY_DAYS}`,
              fix: `Send an expiry from 1 to ${MAX_EXPIRY_DAYS} days`,
            }),
          );
        }
        // ponytail: resize is a database operation with a restart, not built in phase 1 (decisions.md D-DB1).
        if (payload.size !== undefined) {
          return yield* Effect.die(
            new NotImplemented({
              cause: "database.update: resize is not built yet",
              fix: "Change the backup schedule, the tunnel or the consumers for now; resize lands later",
            }),
          );
        }
        // Consumers are services of this database's own project (FR-027); anything else is refused with the field named.
        for (const serviceId of payload.consumers ?? []) {
          const projectId = yield* Effect.promise(() => projectOfService(store, serviceId));
          if (projectId === undefined || projectId !== ancestry.projectId) {
            return yield* deny(
              principal,
              localActions.databaseUpdate,
              ancestry.orgId,
              target,
              new ValidationError({
                field: "consumers",
                cause:
                  projectId === undefined
                    ? `service "${serviceId}" does not exist`
                    : `service "${serviceId}" belongs to another project`,
                fix: "Link only services of this database's project; list them with service.list",
              }),
            );
          }
        }
        const updated: DatabaseRecord = {
          ...database,
          ...(payload.backup === undefined ? {} : { backup: payload.backup }),
          ...(payload.tunnel === undefined ? {} : { tunnel: payload.tunnel }),
          ...(payload.consumers === undefined ? {} : { consumers: payload.consumers }),
        };
        yield* Effect.promise(() => store.databases.put(updated));
        recordSuccess(
          panelAction(localActions.databaseUpdate),
          subject(principal, target, ancestry.orgId),
        );
        return summaryOf(updated);
      }),

    // ponytail: no backup catalog yet, so oldest and lastFull stay null; latest is the last backup the monitor recorded.
    "database.recoveryWindow": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const database = yield* required(
          "database",
          payload.id,
          () => store.databases.get(payload.id),
          "Check the database id, or create the database first",
        );
        const ancestry = yield* Effect.promise(() => environmentTarget(store, database.envId));
        yield* readAccess(store, principal, "database.recoveryWindow", ancestry);
        return { oldest: null, latest: database.lastBackupAt ?? null, lastFull: null };
      }),

    "org.summary": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        yield* readAccess(store, principal, "org.summary", { orgId: payload.orgId });
        const services = yield* Effect.promise(async () => {
          const found: Array<ServiceRecord> = [];
          for (const project of await store.projects.list(payload.orgId)) {
            for (const environment of await store.environments.list(project.id)) {
              found.push(...(await store.services.list(environment.id)));
            }
          }
          return found;
        });
        // "failing": the newest release failed its health check, as the Dashboard's Alerts list shows it. A service with
        // no release yet, or one deploying, is not an alert (bug dashboard-alerts-count).
        const { live, failing } = yield* Effect.promise(async () => {
          const live = new Set<string>();
          const failing = new Set<string>();
          for (const service of services) {
            const releases = await store.releases.list(service.id);
            if (releases.some((release) => release.status === "live")) live.add(service.id);
            const newest = releases.reduce<(typeof releases)[number] | undefined>(
              (top, r) => (top === undefined || r.number > top.number ? r : top),
              undefined,
            );
            if (newest?.status === "failed") failing.add(service.id);
          }
          return { live, failing };
        });
        const vms = (yield* Effect.promise(() => store.vms.list())).filter(
          (vm) => vm.orgId === payload.orgId,
        );
        const healthy = services.filter((service) => live.has(service.id)).length;
        const unhealthyVms = vms.filter((vm) => NEEDS_ATTENTION.has(vm.state)).length;
        return {
          services: services.length,
          healthy,
          alerts: failing.size + unhealthyVms,
          servers: vms.length,
        };
      }),

    "audit.page": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        yield* authorizeCall(
          store,
          principal,
          "audit.page",
          { orgId: payload.orgId },
          localActions.auditQuery,
          { type: "audit", id: payload.orgId },
        );
        const records = yield* Effect.promise(() => store.auditChain.list());
        const page = yield* Effect.try({
          try: () =>
            pageAuditTrail({
              records,
              filters: {
                orgId: payload.orgId,
                ...(payload.person === undefined ? {} : { actor: payload.person }),
                ...(payload.resource === undefined ? {} : { target: payload.resource }),
                ...(payload.outcome === undefined ? {} : { outcome: payload.outcome }),
                ...(payload.action === undefined ? {} : { action: payload.action }),
                ...(payload.from === undefined ? {} : { from: payload.from }),
              },
              ...(payload.cursor === undefined ? {} : { cursor: payload.cursor }),
              ...(payload.limit === undefined ? {} : { limit: payload.limit }),
            }),
          catch: toRefusal,
        });
        return {
          events: page.events.flatMap((record) =>
            toAuditEvent(record).map((event) => ({ ...event, outcome: event.result })),
          ),
          ...(page.cursor === undefined ? {} : { cursor: page.cursor }),
        };
      }),

    "metrics.query": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        // The store refusal names its cause and fix; a series outside the fixed list is the request's field.
        const read = (series: string, selector: string, from: Date, to: Date, byReplica: boolean) =>
          Effect.gen(function* () {
            const stepSeconds = stepFor(from, to);
            const promql = seriesQuery(series, selector, stepSeconds, byReplica);
            if (!promql.ok)
              return yield* Effect.fail(
                new ValidationError({ field: "series", cause: promql.cause, fix: promql.fix }),
              );
            return yield* metrics
              .range({ promql: promql.value, from, to, stepSeconds })
              .pipe(
                Effect.mapError((error) => new Conflict({ cause: error.cause, fix: error.fix })),
              );
          });
        if (payload.scope === "server") {
          const vm = yield* required(
            "vm",
            payload.vmId,
            () => store.vms.get(payload.vmId),
            "Check the VM id with vm.list",
          );
          yield* readAccess(store, principal, "metrics.server", { orgId: vm.orgId });
          const to = new Date();
          const from = new Date(to.getTime() - SERVER_RANGE_MS[payload.range]);
          // The VM's replicas summed: the panel has no host-level series yet, only the replicas the agent reads.
          return yield* read(payload.series, vmSelector(vm.id), from, to, false);
        }
        const service = yield* required(
          "service",
          payload.serviceId,
          () => store.services.get(payload.serviceId),
          "Check the service id, or create the service first",
        );
        const ancestry = yield* Effect.promise(() => serviceTarget(store, service));
        const query = yield* windowQuery(store, principal, ancestry, (tenant) =>
          buildMetricsQuery({
            tenant,
            serviceId: service.id,
            from: new Date(payload.from),
            to: new Date(payload.to),
            limit: 100,
          }),
        );
        // The service's replicas are named `<releaseId>-<index>`: its releases select them, and nothing else can match.
        const releases = yield* Effect.promise(() => store.releases.list(service.id));
        if (releases.length === 0) return [];
        return yield* read(
          payload.series,
          serviceSelector(releases.map((release) => release.id)),
          new Date(query.window.from),
          new Date(query.window.to),
          true,
        );
      }),
  }) satisfies WebHandlers;
