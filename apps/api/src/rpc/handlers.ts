import { resolveTxt } from "node:dns/promises";
import {
  Conflict,
  DrainWouldBreakAvailability,
  ExpiryRequired,
  HostTaken,
  InUse,
  LastOwner,
  NotFound,
  NotVerified,
  OutsideRetention,
  PanelRpc,
  RecentMfaRequired,
  ReleaseNotRetained,
  StorageRequired,
  StorageTestFailed,
  ValidationError,
} from "@scalia/contracts";
import { canTransition, classLimits, DEFAULT_RESOURCE_CLASS, VmState } from "@scalia/domain";
import { Effect } from "effect";
import type { DrainContext } from "evlog";
import type { PanelAuditAction } from "@/audit/actions";
import {
  apiTokenCreate,
  databaseRestore,
  deployRollback,
  deployStart,
  domainAdd,
  envCreate,
  localAuditActions as localActions,
  memberRemove,
  projectCreate,
  secretReveal,
  serviceCreate,
  vmDecommission,
  vmDrain,
  vmRegistrationTokenCreate,
} from "@/audit/actions";
import type { AuditFilters } from "@/audit/query";
import { exportAuditTrail, queryAuditTrail, recordsOfOrg } from "@/audit/query";
import type { AuditSubject, AuditTargetRef } from "@/audit/record";
import { recordDenial, recordSuccess } from "@/audit/record";
import { can } from "@/authz/policy";
import { authorizeProcedure, type Grant, type ProcedureTag, type Target } from "@/authz/procedures";
import type { KeyBytes } from "@/crypto/envelope";
import { createManagedDatabase } from "@/databases/create";
import type { RestoreDriver, SwitchConfirmation } from "@/databases/restore";
import { applyRestoreStep, createRestoreJob } from "@/databases/restore";
import type { ReplicaDriver } from "@/deploy/driver";
import { stepsFor, unconfiguredReplicaDriver } from "@/deploy/driver";
import type { OperationRecord, Steps } from "@/deploy/operation";
import { resume } from "@/deploy/operation";
import { plan } from "@/deploy/plan";
import { keepReleases, rollbackTarget } from "@/deploy/release";
import { newVerificationToken, txtRecordFor, validateCustomHost } from "@/domains/custom";
import { canRemoveMember, createApiTokenExpiry, hashApiToken } from "@/members/rules";
import type { ObservabilityQuery } from "@/observability/query";
import { buildLogQuery, buildMetricsQuery } from "@/observability/query";
import type { Tenant } from "@/observability/tenant";
import { tenantFor } from "@/observability/tenant";
import {
  checkEnvironmentNameFree,
  checkProjectSlugFree,
  checkServiceNameFree,
  createEnvironment,
  createProject,
  createService,
  type Refusal,
} from "@/projects/rules";
import { NotImplemented } from "@/rpc/errors";
import type { AuthenticatorShape, Principal } from "@/rpc/ports";
import { Authenticator, callerOf } from "@/rpc/ports";
import type {
  DatabaseRecord,
  DomainRecord,
  ReleaseRecord,
  RestoreRecord,
  Scope,
  SecretRecord,
  ServiceRecord,
  StorageRecord,
  Store,
  StoredOperation,
} from "@/rpc/store";
import { PanelStore, secretBinding } from "@/rpc/store";
import { canRevealSecret } from "@/secrets/policy";
import type { SecretRecord as ModuleSecret } from "@/secrets/versions";
import { createSecretVersion, deleteSecret, readSecretValue } from "@/secrets/versions";
import type {
  StorageConnectionInput,
  StorageProbePort,
  StorageValidation,
} from "@/storage/connection";
import { removeConnection, validateStorageConnection } from "@/storage/connection";
import { planDrain } from "@/vms/drain";
import { createRegistrationToken } from "@/vms/registration";
import { isolatesFromScheduling } from "@/vms/state";

// Procedures are served by PanelRpc (packages/contracts). Each one either runs its backing modules after an authorization
// check, or dies with NotImplemented that names the missing module. Refusals of audited actions are recorded too.

const DAY_MS = 86_400_000;

// Ids are UUIDv7 because the database columns are uuid (apps/api/src/db/schema.ts).
const newId = (): string => Bun.randomUUIDv7();

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

// audit/actions.ts has no entry for these names yet, so they are defined here. Move them there, then widen
// PanelAuditAction (audit/record.ts takes only that union) and drop the cast in panelAction.
type LocalAction = (typeof localActions)[keyof typeof localActions];
type AnyAction = PanelAuditAction | LocalAction;
// The local actions are DefinedAuditAction values with their own names; record.ts only calls them, so the cast is safe at runtime.
const panelAction = (action: AnyAction): PanelAuditAction => action as PanelAuditAction;
const succeed = (action: AnyAction, auditSubject: AuditSubject) =>
  recordSuccess(panelAction(action), auditSubject);

const subject = (principal: Principal, target: AuditTargetRef, orgId: string): AuditSubject => ({
  actor: { type: "user", id: principal.userId },
  target,
  orgId,
});

// A refusal of an audited action: recorded with its reason, then returned to the caller.
const deny = <E extends { readonly cause: string }>(
  principal: Principal,
  audited: AnyAction,
  orgId: string,
  target: AuditTargetRef,
  error: E,
) => {
  recordDenial(panelAction(audited), subject(principal, target, orgId), error.cause);
  return Effect.fail(error);
};

const required = <A>(kind: string, id: string, load: () => Promise<A | undefined>, fix: string) =>
  Effect.gen(function* () {
    const found = yield* Effect.promise(load);
    if (found === undefined) {
      return yield* Effect.fail(new NotFound({ cause: `${kind} "${id}" does not exist`, fix }));
    }
    return found;
  });

// Rules refusals reach the caller as the errors the create procedures declare. InUse only comes from delete rules; it maps to Conflict.
const rpcRefusal = (refusal: Refusal): ValidationError | Conflict =>
  refusal._tag === "ValidationError"
    ? refusal
    : new Conflict({ cause: refusal.cause, fix: refusal.fix });

// Maps an error thrown by a pure module to the error the procedure declares. Anything else becomes a Conflict naming the cause.
const toRefusal = (error: unknown): ValidationError | Conflict =>
  error instanceof ValidationError
    ? error
    : new Conflict({
        cause: messageOf(error),
        fix: "Check the request and the stored records, then try again",
      });

// Ancestry of a scope, read from the store. An id the store does not know stays empty, which authorizeProcedure refuses.
const scopeTarget = async (store: Store, scope: Scope): Promise<Target> => {
  if (scope.scopeType === "org") return { orgId: scope.scopeId };
  const project = await store.projects.get(scope.scopeId);
  return { orgId: project?.orgId ?? "", projectId: scope.scopeId };
};

const projectTarget = async (store: Store, projectId: string): Promise<Target> => {
  const project = await store.projects.get(projectId);
  return { orgId: project?.orgId ?? "", projectId };
};

const environmentTarget = async (store: Store, environmentId: string): Promise<Target> => {
  const environment = await store.environments.get(environmentId);
  if (environment === undefined) return { orgId: "", environmentId };
  return { ...(await projectTarget(store, environment.projectId)), environmentId };
};

const serviceTarget = async (store: Store, service: ServiceRecord): Promise<Target> => {
  if (service.envId === undefined) return { orgId: "", serviceId: service.id };
  return { ...(await environmentTarget(store, service.envId)), serviceId: service.id };
};

// The caller's roles on the target's organization and project: the only grants authorizeProcedure reads for that target.
const grantsOf = async (
  store: Store,
  userId: string,
  target: Target,
): Promise<ReadonlyArray<Grant>> => {
  const grants: Array<Grant> = [];
  if (target.orgId !== "") {
    const member = await store.members.find({ scopeType: "org", scopeId: target.orgId }, userId);
    if (member !== undefined)
      grants.push({ scopeType: "org", scopeId: target.orgId, role: member.role });
  }
  if (target.projectId !== undefined) {
    const member = await store.members.find(
      { scopeType: "project", scopeId: target.projectId },
      userId,
    );
    if (member !== undefined) {
      grants.push({ scopeType: "project", scopeId: target.projectId, role: member.role });
    }
  }
  return grants;
};

// Runs the procedure's rule on the target's ancestry. A refusal is recorded as a denial, then returned. Returns the caller's grants.
const authorizeCall = (
  store: Store,
  principal: Principal,
  tag: ProcedureTag,
  target: Target,
  audited: AnyAction,
  auditTarget: AuditTargetRef,
) =>
  Effect.gen(function* () {
    const grants = yield* Effect.promise(() => grantsOf(store, principal.userId, target));
    const refusal = authorizeProcedure(tag, { grants }, target);
    if (refusal !== null)
      return yield* deny(principal, audited, target.orgId, auditTarget, refusal);
    return grants;
  });

// Read procedures without an audited action: refused with the rule's Forbidden, not recorded.
const readAccess = (store: Store, principal: Principal, tag: ProcedureTag, target: Target) =>
  Effect.gen(function* () {
    const grants = yield* Effect.promise(() => grantsOf(store, principal.userId, target));
    const refusal = authorizeProcedure(tag, { grants }, target);
    if (refusal !== null) return yield* Effect.fail(refusal);
    return grants;
  });

// Runs the deploy engine from a fresh record, persists every phase change, and records the error of a run that did not complete.
const runEngine = (
  store: Store,
  steps: Steps,
  operation: Pick<StoredOperation, "id" | "kind" | "targetId">,
) =>
  Effect.promise(async () => {
    let last: OperationRecord = { id: operation.id, phase: "pending", completedSteps: [] };
    const persist = async (record: OperationRecord) => {
      last = record;
      await store.operations.put({ ...record, ...operation });
    };
    await persist(last);
    const result = await resume(last, { steps, ledger: new Map(), persist });
    if (!result.ok) {
      await store.operations.put({
        ...last,
        ...operation,
        error: { cause: result.error.cause, fix: result.error.fix },
      });
    }
    return result;
  });

// Replica actions for one release. ponytail: current replicas are not tracked per release (ReplicaRef has no service or release), so every desired replica is a create.
const replicaActions = (service: ServiceRecord, releaseNumber: number, releaseId: string) => {
  const desired = Array.from({ length: service.replicas ?? 1 }, (_, index) => ({
    releaseNumber,
    replicaId: `${releaseId}-${index}`,
  }));
  return plan([], desired);
};

// Makes one release live and supersedes the release that was live before it. The machine allows superseded -> live for rollback.
const promote = async (store: Store, serviceId: string, release: ReleaseRecord) => {
  for (const other of await store.releases.list(serviceId)) {
    if (other.status === "live" && other.id !== release.id)
      await store.releases.put({ ...other, status: "superseded" });
  }
  await store.releases.put({ ...release, status: "live" });
};

// Ports of the handlers. The default wiring refuses where the module's driver does not exist yet, so nothing fakes a success.
export type DataKey =
  | { readonly ok: true; readonly key: KeyBytes }
  | { readonly ok: false; readonly cause: string; readonly fix: string };
export type SecretKeys = { readonly dataKey: (scope: Scope) => Promise<DataKey> };
export type StorageProbeFactory = (input: StorageConnectionInput) => StorageProbePort;
export type TxtLookup = (name: string) => Promise<ReadonlyArray<string>>;
export type Ports = {
  readonly authenticator: AuthenticatorShape;
  readonly replicas: ReplicaDriver;
  readonly keys: SecretKeys;
  readonly storage: StorageProbeFactory;
  readonly txt: TxtLookup;
  readonly restore: RestoreDriver;
};

const noKey: DataKey = {
  ok: false,
  cause: "no data key is configured, so secret values cannot be sealed or opened",
  fix: "Configure the panel key-encryption key and restart the panel. No secret was written.",
};
const noKeys: SecretKeys = { dataKey: async () => noKey };

// Every probe step fails with the same cause: the credential that would sign the S3 requests cannot be read without a data key.
const unreadableStorage: StorageProbeFactory = () => {
  const cause = "no S3 credential can be read: the panel data key is not configured";
  const fail = async (): Promise<never> => {
    throw new Error(cause);
  };
  return { put: fail, get: fail, list: fail, remove: fail, objectLockEnabled: fail };
};

const dnsTxt: TxtLookup = async (name) => (await resolveTxt(name)).map((chunks) => chunks.join(""));

const NO_RESTORE_DRIVER =
  "no restore driver is configured: the point-in-time restore runs on the database host, which is not connected";
const noRestore: RestoreDriver = {
  restore: async () => {
    throw new Error(NO_RESTORE_DRIVER);
  },
  validate: async () => {
    throw new Error(NO_RESTORE_DRIVER);
  },
  switchTo: async () => {
    throw new Error(NO_RESTORE_DRIVER);
  },
  discard: async () => {
    throw new Error(NO_RESTORE_DRIVER);
  },
};

export const defaultPorts: Omit<Ports, "authenticator"> = {
  replicas: unconfiguredReplicaDriver,
  keys: noKeys,
  storage: unreadableStorage,
  txt: dnsTxt,
  restore: noRestore,
};

const missing = (procedure: string, cause: string, fix: string) => () =>
  Effect.die(new NotImplemented({ cause: `${procedure}: ${cause}`, fix }));

// The module scopes a secret to a service and an environment. The panel scopes it to an org or project, and the store key carries that.
// The module reads only name, versions and deleted, so its scope is a placeholder here.
const UNSCOPED = { serviceId: "", environmentId: "" };
const moduleView = (record: SecretRecord): ModuleSecret => ({
  scope: UNSCOPED,
  name: record.name,
  deleted: record.deleted,
  versions: record.versions,
});
const currentVersion = (record: SecretRecord): number =>
  record.versions.reduce((max, item) => Math.max(max, item.version), 0);

const keyOrRefuse = (keys: SecretKeys, scope: Scope) =>
  Effect.gen(function* () {
    const key = yield* Effect.promise(() => keys.dataKey(scope));
    if (!key.ok) return yield* Effect.fail(new Conflict({ cause: key.cause, fix: key.fix }));
    return key.key;
  });

const storageRefusal = (validation: Extract<StorageValidation, { readonly ok: false }>) =>
  validation.steps.length === 0
    ? new ValidationError({ field: "storage", cause: validation.cause, fix: validation.fix })
    : new StorageTestFailed({ cause: validation.cause, fix: validation.fix });

const toStorageConnection = (record: StorageRecord) => ({
  id: record.id,
  orgId: record.orgId,
  name: record.name,
  endpoint: record.connection.endpoint,
  bucket: record.connection.bucket,
  status: record.connection.status,
});

const toDomain = (record: DomainRecord) => ({
  id: record.id,
  serviceId: record.serviceId,
  host: record.host,
  kind: record.kind,
  status: record.status,
  expectedTxt: record.expectedTxt,
});

const toRestoreJob = (record: RestoreRecord) => ({
  id: record.id,
  databaseId: record.databaseId,
  pointInTime: record.job.pointInTime.toISOString(),
  status: record.job.phase,
});

const toAuditEvent = (record: DrainContext) => {
  const audit = record.event.audit;
  if (audit === undefined) return [];
  return [
    {
      id: audit.hash ?? "",
      actor: `${audit.actor.type}:${audit.actor.id}`,
      action: audit.action,
      target: audit.target === undefined ? "" : `${audit.target.type}:${audit.target.id}`,
      result: audit.outcome,
      at: record.event.timestamp,
    },
  ];
};

const auditFilters = (input: {
  readonly orgId: string;
  readonly action?: string | undefined;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
}): AuditFilters => ({
  orgId: input.orgId,
  ...(input.action === undefined ? {} : { action: input.action }),
  ...(input.from === undefined ? {} : { from: input.from }),
  ...(input.to === undefined ? {} : { to: input.to }),
});

// Observability reads: the tenant comes from the principal, the window from the request. The store read itself is not built yet.
const windowQuery = (
  store: Store,
  principal: Principal,
  ancestry: Target,
  build: (tenant: Tenant) => ObservabilityQuery,
) =>
  Effect.gen(function* () {
    const grants = yield* Effect.promise(() => grantsOf(store, principal.userId, ancestry));
    const tenant = tenantFor({ grants }, ancestry);
    if (!("orgId" in tenant)) return yield* Effect.fail(tenant);
    return yield* Effect.try({ try: () => build(tenant), catch: toRefusal });
  });

// Exported so the wiring tests can call a handler without the wire decode, which refuses an invalid slug before the rules run.
export const buildHandlers = (store: Store, ports: Ports) => {
  const { authenticator, replicas } = ports;
  return PanelRpc.of({
    "org.get": missing(
      "org.get",
      "no org store or org module exists yet",
      "Add the org record and its read path",
    ),
    "project.list": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const target = { orgId: payload.orgId };
        yield* readAccess(store, principal, "project.list", target);
        return yield* Effect.promise(() => store.projects.list(payload.orgId));
      }),
    "project.create": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const id = newId();
        const target = { type: "project", id };
        yield* authorizeCall(
          store,
          principal,
          "project.create",
          { orgId: payload.orgId },
          projectCreate,
          target,
        );
        const draft = createProject({
          orgId: payload.orgId,
          name: payload.name,
          slug: payload.slug,
        });
        if (!draft.ok) return yield* Effect.fail(rpcRefusal(draft.error));
        const siblings = yield* Effect.promise(() => store.projects.list(payload.orgId));
        const free = checkProjectSlugFree(siblings, payload.orgId, payload.slug);
        if (!free.ok) return yield* Effect.fail(rpcRefusal(free.error));
        // ponytail: check then insert. The unique index on (org, slug) is the backstop; Postgres reports a race as a defect.
        const project = { id, ...draft.value };
        yield* Effect.promise(() => store.projects.put(project));
        recordSuccess(projectCreate, subject(principal, target, payload.orgId));
        return project;
      }),

    "env.list": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const project = yield* required(
          "project",
          payload.projectId,
          () => store.projects.get(payload.projectId),
          "Check the project id, or create the project first",
        );
        yield* readAccess(store, principal, "env.list", {
          orgId: project.orgId,
          projectId: project.id,
        });
        return yield* Effect.promise(() => store.environments.list(payload.projectId));
      }),
    "env.create": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const project = yield* required(
          "project",
          payload.projectId,
          () => store.projects.get(payload.projectId),
          "Check the project id, or create the project first",
        );
        const id = newId();
        const target = { type: "environment", id };
        yield* authorizeCall(
          store,
          principal,
          "env.create",
          { orgId: project.orgId, projectId: project.id },
          envCreate,
          target,
        );
        const draft = createEnvironment({
          projectId: payload.projectId,
          name: payload.name,
          kind: payload.kind,
        });
        if (!draft.ok) return yield* Effect.fail(rpcRefusal(draft.error));
        const siblings = yield* Effect.promise(() => store.environments.list(payload.projectId));
        const free = checkEnvironmentNameFree(siblings, payload.projectId, payload.name);
        if (!free.ok) return yield* Effect.fail(rpcRefusal(free.error));
        const environment = { id, ...draft.value };
        yield* Effect.promise(() => store.environments.put(environment));
        recordSuccess(envCreate, subject(principal, target, project.orgId));
        return environment;
      }),

    "service.get": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const service = yield* required(
          "service",
          payload.serviceId,
          () => store.services.get(payload.serviceId),
          "Check the service id, or create the service first",
        );
        const ancestry = yield* Effect.promise(() => serviceTarget(store, service));
        yield* readAccess(store, principal, "service.get", ancestry);
        if (
          service.envId === undefined ||
          service.name === undefined ||
          service.port === undefined ||
          service.replicas === undefined ||
          service.exposed === undefined ||
          service.healthCheck === undefined
        ) {
          return yield* Effect.fail(
            new NotFound({
              cause: `service "${service.id}" has no config; it was seeded without service.create`,
              fix: "Create the service with service.create",
            }),
          );
        }
        return {
          id: service.id,
          envId: service.envId,
          name: service.name,
          port: service.port,
          replicas: service.replicas,
          exposed: service.exposed,
          healthCheck: service.healthCheck,
        };
      }),
    "service.create": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const environment = yield* required(
          "environment",
          payload.envId,
          () => store.environments.get(payload.envId),
          "Check the environment id, or create the environment first",
        );
        const id = newId();
        const target = { type: "service", id };
        const ancestry = yield* Effect.promise(() => environmentTarget(store, environment.id));
        yield* authorizeCall(store, principal, "service.create", ancestry, serviceCreate, target);
        const resourceClass = payload.resourceClass ?? DEFAULT_RESOURCE_CLASS;
        const custom =
          payload.cpuMillicores === undefined || payload.memoryMb === undefined
            ? undefined
            : { cpuMillicores: payload.cpuMillicores, memoryMb: payload.memoryMb };
        const sized = classLimits(resourceClass, custom);
        if (!sized.ok) {
          return yield* Effect.fail(
            new ValidationError({
              field: sized.error.field,
              cause: sized.error.cause,
              fix: sized.error.fix,
            }),
          );
        }
        const draft = createService({
          envId: payload.envId,
          name: payload.name,
          port: payload.port,
          replicas: payload.replicas,
          healthCheck: payload.healthCheck,
          resourceClass,
          exposed: payload.exposed,
        });
        if (!draft.ok) return yield* Effect.fail(rpcRefusal(draft.error));
        const siblings = yield* Effect.promise(() => store.services.list(payload.envId));
        const named = siblings.flatMap((s) =>
          s.envId === undefined || s.name === undefined ? [] : [{ envId: s.envId, name: s.name }],
        );
        const free = checkServiceNameFree(named, payload.envId, payload.name);
        if (!free.ok) return yield* Effect.fail(rpcRefusal(free.error));
        // A named class stores only its name; custom stores the two numbers the caller gave.
        const service = {
          id,
          resourceClass,
          ...(resourceClass === "custom"
            ? { cpuMillicores: sized.value.cpuMillicores, memoryMb: sized.value.memoryMb }
            : {}),
          envId: payload.envId,
          name: payload.name,
          port: payload.port,
          replicas: payload.replicas,
          exposed: payload.exposed,
          healthCheck: payload.healthCheck,
        };
        yield* Effect.promise(() =>
          store.services.put({
            ...service,
            scope: { scopeType: "project", scopeId: environment.projectId },
          }),
        );
        recordSuccess(serviceCreate, subject(principal, target, ancestry.orgId));
        return service;
      }),
    "service.update": missing(
      "service.update",
      "no service update path exists yet",
      "Add the service update path",
    ),
    "member.set": missing(
      "member.set",
      "the spec defines the last-owner rule for removal only (members/rules.ts), not for role changes",
      "Define the role-change rule in the spec, then add it to members/rules.ts",
    ),

    "member.remove": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const scope: Scope = { scopeType: payload.scopeType, scopeId: payload.scopeId };
        const target = { type: "member", id: payload.userId };
        const ancestry = yield* Effect.promise(() => scopeTarget(store, scope));
        yield* authorizeCall(store, principal, "member.remove", ancestry, memberRemove, target);
        const members = yield* Effect.promise(() => store.members.list(scope));
        const removed = members.find((m) => m.userId === payload.userId);
        if (removed === undefined) {
          return yield* Effect.fail(
            new NotFound({
              cause: `user "${payload.userId}" is not a member of ${scope.scopeType} "${scope.scopeId}"`,
              fix: "List the members of this scope and remove one that exists",
            }),
          );
        }
        const owners = members.filter((m) => m.role === "owner").map((m) => m.userId);
        const verdict = canRemoveMember(owners, payload.userId);
        if (!verdict.ok) {
          return yield* deny(
            principal,
            memberRemove,
            ancestry.orgId,
            target,
            new LastOwner({ cause: verdict.cause, fix: verdict.fix }),
          );
        }
        yield* Effect.promise(() => store.members.remove(removed.id));
        recordSuccess(memberRemove, subject(principal, target, ancestry.orgId));
        return removed;
      }),

    "apiToken.create": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const scope: Scope = { scopeType: payload.scopeType, scopeId: payload.scopeId };
        const id = newId();
        const target = { type: "apiToken", id };
        const ancestry = yield* Effect.promise(() => scopeTarget(store, scope));
        yield* authorizeCall(store, principal, "apiToken.create", ancestry, apiTokenCreate, target);
        const expiresAt = new Date(payload.expiresAt);
        if (Number.isNaN(expiresAt.getTime())) {
          return yield* Effect.fail(
            new ValidationError({
              field: "expiresAt",
              cause: `"${payload.expiresAt}" is not a date-time`,
              fix: "Send an ISO 8601 date-time, for example 2027-01-31T00:00:00Z",
            }),
          );
        }
        // ponytail: the token rule counts whole days, so the expiry is rounded to the nearest day. Add an exact-timestamp rule when the spec defines one.
        const now = new Date();
        const expiry = createApiTokenExpiry(
          now,
          Math.round((expiresAt.getTime() - now.getTime()) / DAY_MS),
        );
        if (!expiry.ok) {
          return yield* deny(
            principal,
            apiTokenCreate,
            ancestry.orgId,
            target,
            new ExpiryRequired({ cause: expiry.cause, fix: expiry.fix }),
          );
        }
        // The plain token is returned once and never stored: only its hash is (members/rules.ts).
        const token = crypto.getRandomValues(new Uint8Array(32)).toHex();
        const expiresAtIso = expiry.value.toISOString();
        yield* Effect.promise(() =>
          store.apiTokens.insert({
            id,
            name: payload.name,
            scope,
            role: payload.role,
            tokenHash: hashApiToken(token),
            expiresAt: expiresAtIso,
          }),
        );
        recordSuccess(apiTokenCreate, subject(principal, target, ancestry.orgId));
        return { id, token, expiresAt: expiresAtIso };
      }),

    "apiToken.revoke": missing(
      "apiToken.revoke",
      "no revocation write exists yet (verifyApiTokenExpiry only checks a revoked flag)",
      "Add the revoke write to the token store, then audit it with apiTokenRevoke",
    ),

    "deploy.start": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const service = yield* required(
          "service",
          payload.serviceId,
          () => store.services.get(payload.serviceId),
          "Check the service id, or create the service first",
        );
        const target = { type: "service", id: payload.serviceId };
        const ancestry = yield* Effect.promise(() => serviceTarget(store, service));
        yield* authorizeCall(store, principal, "deploy.start", ancestry, deployStart, target);
        const releases = yield* Effect.promise(() => store.releases.list(service.id));
        const number = releases.reduce((max, r) => Math.max(max, r.number), 0) + 1;
        const release: ReleaseRecord = {
          id: newId(),
          serviceId: service.id,
          number,
          imageDigest: payload.imageDigest,
          status: "pending",
        };
        yield* Effect.promise(() => store.releases.put(release));
        yield* Effect.promise(() => store.releases.put({ ...release, status: "deploying" }));
        const operation = { id: newId(), kind: "deploy" as const, targetId: service.id };
        const result = yield* runEngine(
          store,
          stepsFor(
            replicas,
            service.id,
            payload.imageDigest,
            replicaActions(service, number, release.id),
          ),
          operation,
        );
        if (result.ok) {
          yield* Effect.promise(() => promote(store, service.id, release));
          recordSuccess(deployStart, subject(principal, target, ancestry.orgId));
        } else {
          yield* Effect.promise(() => store.releases.put({ ...release, status: "failed" }));
          yield* Effect.logWarning("deploy operation did not complete", {
            operationId: operation.id,
            phase: result.phase,
            cause: result.error.cause,
            fix: result.error.fix,
          });
        }
        return {
          id: operation.id,
          kind: "deploy" as const,
          targetId: service.id,
          phase: result.phase,
        };
      }),

    "release.list": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const service = yield* required(
          "service",
          payload.serviceId,
          () => store.services.get(payload.serviceId),
          "Check the service id, or create the service first",
        );
        const ancestry = yield* Effect.promise(() => serviceTarget(store, service));
        yield* readAccess(store, principal, "release.list", ancestry);
        const releases = yield* Effect.promise(() => store.releases.list(service.id));
        // Retention decides which releases are still listed; the rollback target is always among them.
        const kept = new Set(keepReleases(releases).kept.map((r) => r.id));
        return releases
          .filter((r) => kept.has(r.id))
          .map((r) => ({
            id: r.id,
            serviceId: r.serviceId,
            number: r.number,
            imageDigest: r.imageDigest,
            status: r.status,
          }));
      }),

    "deploy.rollback": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const service = yield* required(
          "service",
          payload.serviceId,
          () => store.services.get(payload.serviceId),
          "Check the service id, or create the service first",
        );
        const target = { type: "service", id: payload.serviceId };
        const ancestry = yield* Effect.promise(() => serviceTarget(store, service));
        yield* authorizeCall(store, principal, "deploy.rollback", ancestry, deployRollback, target);
        const releases = yield* Effect.promise(() => store.releases.list(payload.serviceId));
        const live = releases.find((r) => r.status === "live");
        if (live === undefined) {
          return yield* Effect.fail(
            new Conflict({
              cause: `service "${payload.serviceId}" has no live release to roll back from`,
              fix: "Deploy a release first; a rollback needs a live release",
            }),
          );
        }
        const retained = keepReleases(releases);
        const keptIds = new Set(retained.kept.map((r) => r.id));
        const requested = releases.find((r) => r.number === payload.releaseNumber);
        if (requested === undefined || !keptIds.has(requested.id)) {
          return yield* deny(
            principal,
            deployRollback,
            ancestry.orgId,
            target,
            new ReleaseNotRetained({
              cause: `release ${payload.releaseNumber} is not retained for service "${payload.serviceId}"`,
              fix: "Pick a retained release from release.list",
            }),
          );
        }
        const choice = rollbackTarget(retained.kept, live.number);
        if (!choice.ok) {
          return yield* deny(
            principal,
            deployRollback,
            ancestry.orgId,
            target,
            new ReleaseNotRetained({ cause: choice.error.cause, fix: choice.error.fix }),
          );
        }
        if (choice.release.number !== requested.number) {
          return yield* Effect.fail(
            new Conflict({
              cause: `release ${requested.number} is not the rollback target; the newest retained release below live ${live.number} is ${choice.release.number}`,
              fix: `Roll back to release ${choice.release.number}`,
            }),
          );
        }
        const operation = { id: newId(), kind: "rollback" as const, targetId: payload.serviceId };
        const result = yield* runEngine(
          store,
          stepsFor(
            replicas,
            payload.serviceId,
            requested.imageDigest,
            replicaActions(service, requested.number, requested.id),
          ),
          operation,
        );
        if (result.ok) {
          yield* Effect.promise(() => promote(store, service.id, requested));
          recordSuccess(deployRollback, subject(principal, target, ancestry.orgId));
        } else {
          yield* Effect.logWarning("rollback operation did not complete", {
            operationId: operation.id,
            phase: result.phase,
            cause: result.error.cause,
            fix: result.error.fix,
          });
        }
        return {
          id: operation.id,
          kind: "rollback" as const,
          targetId: payload.serviceId,
          phase: result.phase,
        };
      }),

    "operation.watch": missing(
      "operation.watch",
      "no operation event feed exists yet",
      "Add the operation event store, then stream it from operation.watch",
    ),

    "secret.list": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const scope: Scope = { scopeType: payload.scopeType, scopeId: payload.scopeId };
        const ancestry = yield* Effect.promise(() => scopeTarget(store, scope));
        yield* readAccess(store, principal, "secret.list", ancestry);
        const records = yield* Effect.promise(() => store.secrets.list(scope));
        return records
          .filter((record) => !record.deleted)
          .map((record) => ({
            name: record.name,
            scopeType: record.scopeType,
            scopeId: record.scopeId,
            version: currentVersion(record),
          }));
      }),
    "secret.set": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const scope: Scope = { scopeType: payload.scopeType, scopeId: payload.scopeId };
        const target = { type: "secret", id: payload.name };
        const ancestry = yield* Effect.promise(() => scopeTarget(store, scope));
        yield* authorizeCall(
          store,
          principal,
          "secret.set",
          ancestry,
          localActions.secretSet,
          target,
        );
        const key = yield* keyOrRefuse(ports.keys, scope);
        const existing = yield* Effect.promise(() => store.secrets.get(scope, payload.name));
        const previous = existing?.versions ?? [];
        const version = yield* Effect.promise(() =>
          createSecretVersion(
            previous,
            key,
            new TextEncoder().encode(payload.value),
            secretBinding(scope, payload.name),
          ),
        );
        const record: SecretRecord = {
          scopeType: scope.scopeType,
          scopeId: scope.scopeId,
          name: payload.name,
          deleted: false,
          versions: [...previous, version],
        };
        yield* Effect.promise(() => store.secrets.put(record));
        succeed(localActions.secretSet, subject(principal, target, ancestry.orgId));
        return {
          name: payload.name,
          scopeType: scope.scopeType,
          scopeId: scope.scopeId,
          version: version.version,
        };
      }),
    "secret.delete": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const scope: Scope = { scopeType: payload.scopeType, scopeId: payload.scopeId };
        const target = { type: "secret", id: payload.name };
        const ancestry = yield* Effect.promise(() => scopeTarget(store, scope));
        yield* authorizeCall(
          store,
          principal,
          "secret.delete",
          ancestry,
          localActions.secretDelete,
          target,
        );
        const existing = yield* Effect.promise(() => store.secrets.get(scope, payload.name));
        if (existing === undefined || existing.deleted) {
          return yield* Effect.fail(
            new NotFound({
              cause: `secret "${payload.name}" does not exist in this scope`,
              fix: "List the secrets of this scope and delete one that exists",
            }),
          );
        }
        // Versions are kept by deleteSecret, so the audit path can still read them.
        const deleted = deleteSecret(moduleView(existing));
        yield* Effect.promise(() => store.secrets.put({ ...existing, deleted: deleted.deleted }));
        succeed(localActions.secretDelete, subject(principal, target, ancestry.orgId));
        return undefined;
      }),
    "secret.reveal": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const scope: Scope = { scopeType: payload.scopeType, scopeId: payload.scopeId };
        const target = { type: "secret", id: payload.name };
        const ancestry = yield* Effect.promise(() => scopeTarget(store, scope));
        const grants = yield* authorizeCall(
          store,
          principal,
          "secret.reveal",
          ancestry,
          secretReveal,
          target,
        );
        // The gate passed, so one grant can reveal. The viewer fallback fails closed if that ever stops holding.
        const role = grants.map((g) => g.role).find((r) => can(r, "reveal-secret")) ?? "viewer";
        const decision = canRevealSecret({ role, recentMfaAt: principal.recentMfaAt }, new Date());
        if (decision.refusal !== null) {
          return yield* deny(
            principal,
            secretReveal,
            ancestry.orgId,
            target,
            new RecentMfaRequired({
              cause: decision.refusal.cause,
              fix: decision.refusal.fix,
            }),
          );
        }
        const existing = yield* Effect.promise(() => store.secrets.get(scope, payload.name));
        if (existing === undefined || existing.deleted) {
          return yield* Effect.fail(
            new NotFound({
              cause: `secret "${payload.name}" does not exist in this scope`,
              fix: "List the secrets of this scope and reveal one that exists",
            }),
          );
        }
        const key = yield* keyOrRefuse(ports.keys, scope);
        const value = yield* Effect.tryPromise({
          try: () => readSecretValue(moduleView(existing), currentVersion(existing), key),
          catch: (error) =>
            error instanceof NotFound
              ? error
              : new Conflict({
                  cause: `secret "${payload.name}" could not be opened: ${messageOf(error)}`,
                  fix: "Check the panel data key. No value was returned.",
                }),
        });
        // The trail records the name only. The value leaves this handler in the response and nowhere else.
        succeed(secretReveal, subject(principal, target, ancestry.orgId));
        return { name: payload.name, value: new TextDecoder().decode(value) };
      }),

    "storage.connect": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const id = newId();
        const target = { type: "storage", id };
        yield* authorizeCall(
          store,
          principal,
          "storage.connect",
          { orgId: payload.orgId },
          localActions.storageConnect,
          target,
        );
        const declared: StorageConnectionInput = {
          endpoint: payload.endpoint,
          bucket: payload.bucket,
          region: payload.region,
          prefix: payload.prefix ?? "",
          objectLock: payload.objectLock,
          credentialSecretName: payload.credentialSecretName,
          // ponytail: no organization Object Lock policy is stored yet, so no org requires it.
          organizationRequiresObjectLock: false,
        };
        const validation = yield* Effect.promise(() =>
          validateStorageConnection(declared, ports.storage(declared)),
        );
        if (!validation.ok) {
          return yield* deny(
            principal,
            localActions.storageConnect,
            payload.orgId,
            target,
            storageRefusal(validation),
          );
        }
        // The contract has no warnings field, so an Object Lock warning reaches the operator through the log.
        for (const warning of validation.warnings) yield* Effect.logWarning(warning);
        const record: StorageRecord = {
          id,
          orgId: payload.orgId,
          name: payload.name,
          declared,
          connection: validation.value,
        };
        yield* Effect.promise(() => store.storage.put(record));
        succeed(localActions.storageConnect, subject(principal, target, payload.orgId));
        return toStorageConnection(record);
      }),
    "storage.validate": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const record = yield* required(
          "storage connection",
          payload.storageId,
          () => store.storage.get(payload.storageId),
          "Check the storage id with storage.list",
        );
        const target = { type: "storage", id: record.id };
        yield* authorizeCall(
          store,
          principal,
          "storage.validate",
          { orgId: record.orgId },
          localActions.storageConnect,
          target,
        );
        const validation = yield* Effect.promise(() =>
          validateStorageConnection(record.declared, ports.storage(record.declared)),
        );
        if (!validation.ok) {
          return yield* deny(
            principal,
            localActions.storageConnect,
            record.orgId,
            target,
            storageRefusal(validation),
          );
        }
        yield* Effect.promise(() => store.storage.put({ ...record, connection: validation.value }));
        return {
          storageId: record.id,
          passed: true,
          detail:
            validation.warnings.length === 0
              ? "all probe steps passed"
              : validation.warnings.join("; "),
        };
      }),
    "storage.list": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        yield* readAccess(store, principal, "storage.list", { orgId: payload.orgId });
        const records = yield* Effect.promise(() => store.storage.list(payload.orgId));
        return records.map(toStorageConnection);
      }),
    "storage.remove": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const record = yield* required(
          "storage connection",
          payload.storageId,
          () => store.storage.get(payload.storageId),
          "Check the storage id with storage.list",
        );
        const target = { type: "storage", id: record.id };
        yield* authorizeCall(
          store,
          principal,
          "storage.remove",
          { orgId: record.orgId },
          localActions.storageRemove,
          target,
        );
        const users = yield* Effect.promise(() => store.databases.usingStorage(record.id));
        const verdict = removeConnection(
          record.connection,
          users.map((database) => ({ kind: "managed_database" as const, name: database.id })),
        );
        if (!verdict.ok) {
          return yield* deny(
            principal,
            localActions.storageRemove,
            record.orgId,
            target,
            new InUse({ cause: verdict.cause, fix: verdict.fix }),
          );
        }
        yield* Effect.promise(() => store.storage.remove(record.id));
        succeed(localActions.storageRemove, subject(principal, target, record.orgId));
        return undefined;
      }),

    "database.create": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const environment = yield* required(
          "environment",
          payload.envId,
          () => store.environments.get(payload.envId),
          "Check the environment id, or create the environment first",
        );
        const id = newId();
        const target = { type: "database", id };
        const ancestry = yield* Effect.promise(() => environmentTarget(store, environment.id));
        yield* authorizeCall(
          store,
          principal,
          "database.create",
          ancestry,
          localActions.databaseCreate,
          target,
        );
        let storage: StorageRecord | undefined;
        const storageId = payload.storageId;
        if (storageId !== undefined) {
          const found = yield* Effect.promise(() => store.storage.get(storageId));
          // A connection of another organization is reported as missing, not as forbidden, so its id is not confirmed.
          if (found === undefined || found.orgId !== ancestry.orgId) {
            return yield* Effect.fail(
              new NotFound({
                cause: `storage connection "${payload.storageId}" does not exist`,
                fix: "Check the storage id with storage.list",
              }),
            );
          }
          storage = found;
        }
        const draft = createManagedDatabase({
          environment: { name: environment.name, kind: environment.kind },
          version: Number(payload.version),
          sizeClass: payload.sizeClass,
          storageConnection: storage?.connection ?? null,
        });
        if (!draft.ok) {
          const needsStorage =
            environment.kind !== "preview" && storage?.connection.status !== "validated";
          return yield* deny(
            principal,
            localActions.databaseCreate,
            ancestry.orgId,
            target,
            needsStorage
              ? new StorageRequired({ cause: draft.cause, fix: draft.fix })
              : new ValidationError({ field: "database", cause: draft.cause, fix: draft.fix }),
          );
        }
        const record: DatabaseRecord = {
          id,
          envId: environment.id,
          version: String(draft.value.version),
          sizeClass: draft.value.sizeClass,
          storageId: storage?.id ?? null,
          status: draft.value.status,
        };
        yield* Effect.promise(() => store.databases.put(record));
        succeed(localActions.databaseCreate, subject(principal, target, ancestry.orgId));
        return record;
      }),
    "database.get": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const database = yield* required(
          "database",
          payload.databaseId,
          () => store.databases.get(payload.databaseId),
          "Check the database id, or create the database first",
        );
        const ancestry = yield* Effect.promise(() => environmentTarget(store, database.envId));
        yield* readAccess(store, principal, "database.get", ancestry);
        return database;
      }),
    "database.delete": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const database = yield* required(
          "database",
          payload.databaseId,
          () => store.databases.get(payload.databaseId),
          "Check the database id, or create the database first",
        );
        const target = { type: "database", id: database.id };
        const ancestry = yield* Effect.promise(() => environmentTarget(store, database.envId));
        yield* authorizeCall(
          store,
          principal,
          "database.delete",
          ancestry,
          localActions.databaseDelete,
          target,
        );
        yield* Effect.promise(() => store.databases.remove(database.id));
        succeed(localActions.databaseDelete, subject(principal, target, ancestry.orgId));
        return undefined;
      }),
    "database.restore": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const database = yield* required(
          "database",
          payload.databaseId,
          () => store.databases.get(payload.databaseId),
          "Check the database id, or create the database first",
        );
        const target = { type: "database", id: database.id };
        const ancestry = yield* Effect.promise(() => environmentTarget(store, database.envId));
        yield* authorizeCall(
          store,
          principal,
          "database.restore",
          ancestry,
          databaseRestore,
          target,
        );
        const pointInTime = new Date(payload.pointInTime);
        const id = newId();
        // ponytail: the restore id doubles as the instance id; restore_job has no instance column.
        const created = createRestoreJob({ id, instanceId: id, pointInTime, now: new Date() });
        if (!created.ok) {
          return yield* deny(
            principal,
            databaseRestore,
            ancestry.orgId,
            target,
            Number.isNaN(pointInTime.getTime())
              ? new ValidationError({
                  field: "pointInTime",
                  cause: created.cause,
                  fix: created.fix,
                })
              : new OutsideRetention({ cause: created.cause, fix: created.fix }),
          );
        }
        let record: RestoreRecord = { id, databaseId: database.id, job: created.value };
        yield* Effect.promise(() => store.restores.put(record));
        // The restore runs to awaiting_confirmation. The switch to the new instance waits for restore.confirm.
        for (const to of ["restoring", "validating", "awaiting_confirmation"] as const) {
          const outcome = yield* Effect.promise(() =>
            applyRestoreStep(record.job, to, ports.restore),
          );
          record = { ...record, job: outcome.job };
          yield* Effect.promise(() => store.restores.put(record));
          if (!outcome.ok) {
            return yield* Effect.fail(new Conflict({ cause: outcome.cause, fix: outcome.fix }));
          }
        }
        succeed(databaseRestore, subject(principal, target, ancestry.orgId));
        return toRestoreJob(record);
      }),
    "restore.confirm": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const record = yield* required(
          "restore",
          payload.restoreId,
          () => store.restores.get(payload.restoreId),
          "Check the restore id, or start a restore first",
        );
        const database = yield* required(
          "database",
          record.databaseId,
          () => store.databases.get(record.databaseId),
          "Check the database of this restore",
        );
        const target = { type: "restore", id: record.id };
        const ancestry = yield* Effect.promise(() => environmentTarget(store, database.envId));
        yield* authorizeCall(
          store,
          principal,
          "restore.confirm",
          ancestry,
          localActions.restoreConfirm,
          target,
        );
        // Calling restore.confirm is the explicit confirmation of the switch, given by the caller. Without it the restore stays awaiting.
        const confirmation: SwitchConfirmation = { confirmed: true, by: principal.userId };
        const outcome = yield* Effect.promise(() =>
          applyRestoreStep(record.job, "switched", ports.restore, confirmation),
        );
        const updated: RestoreRecord = { ...record, job: outcome.job };
        yield* Effect.promise(() => store.restores.put(updated));
        if (!outcome.ok)
          return yield* Effect.fail(new Conflict({ cause: outcome.cause, fix: outcome.fix }));
        succeed(localActions.restoreConfirm, subject(principal, target, ancestry.orgId));
        return toRestoreJob(updated);
      }),
    "restore.discard": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const record = yield* required(
          "restore",
          payload.restoreId,
          () => store.restores.get(payload.restoreId),
          "Check the restore id, or start a restore first",
        );
        const database = yield* required(
          "database",
          record.databaseId,
          () => store.databases.get(record.databaseId),
          "Check the database of this restore",
        );
        const target = { type: "restore", id: record.id };
        const ancestry = yield* Effect.promise(() => environmentTarget(store, database.envId));
        yield* authorizeCall(
          store,
          principal,
          "restore.discard",
          ancestry,
          localActions.restoreDiscard,
          target,
        );
        const outcome = yield* Effect.promise(() =>
          applyRestoreStep(record.job, "discarded", ports.restore),
        );
        const updated: RestoreRecord = { ...record, job: outcome.job };
        yield* Effect.promise(() => store.restores.put(updated));
        if (!outcome.ok)
          return yield* Effect.fail(new Conflict({ cause: outcome.cause, fix: outcome.fix }));
        succeed(localActions.restoreDiscard, subject(principal, target, ancestry.orgId));
        return toRestoreJob(updated);
      }),

    "vm.list": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        yield* readAccess(store, principal, "vm.list", { orgId: payload.orgId });
        const vms = yield* Effect.promise(() => store.vms.list());
        return vms.filter((vm) => vm.orgId === payload.orgId);
      }),
    "vm.get": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const vm = yield* required(
          "vm",
          payload.vmId,
          () => store.vms.get(payload.vmId),
          "Check the VM id with vm.list",
        );
        yield* readAccess(store, principal, "vm.get", { orgId: vm.orgId });
        return vm;
      }),
    "vm.cordon": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const vm = yield* required(
          "vm",
          payload.vmId,
          () => store.vms.get(payload.vmId),
          "Check the VM id with vm.list",
        );
        const target = { type: "vm", id: payload.vmId };
        yield* authorizeCall(
          store,
          principal,
          "vm.cordon",
          { orgId: vm.orgId },
          localActions.vmCordon,
          target,
        );
        if (!canTransition(VmState, vm.state, "cordoned")) {
          return yield* deny(
            principal,
            localActions.vmCordon,
            vm.orgId,
            target,
            new Conflict({
              cause: `vm "${vm.id}" is ${vm.state}; only a ready VM can be cordoned`,
              fix: "Wait until the VM is ready, then cordon it",
            }),
          );
        }
        const updated = { ...vm, state: "cordoned" as const };
        yield* Effect.promise(() => store.vms.put(updated));
        succeed(localActions.vmCordon, subject(principal, target, vm.orgId));
        return updated;
      }),
    "vm.uncordon": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const vm = yield* required(
          "vm",
          payload.vmId,
          () => store.vms.get(payload.vmId),
          "Check the VM id with vm.list",
        );
        const target = { type: "vm", id: payload.vmId };
        yield* authorizeCall(
          store,
          principal,
          "vm.uncordon",
          { orgId: vm.orgId },
          localActions.vmUncordon,
          target,
        );
        if (!canTransition(VmState, vm.state, "ready")) {
          return yield* deny(
            principal,
            localActions.vmUncordon,
            vm.orgId,
            target,
            new Conflict({
              cause: `vm "${vm.id}" is ${vm.state}; only a cordoned VM can be uncordoned`,
              fix: "Cordon the VM first, or wait for it to leave its current state",
            }),
          );
        }
        const updated = { ...vm, state: "ready" as const };
        yield* Effect.promise(() => store.vms.put(updated));
        succeed(localActions.vmUncordon, subject(principal, target, vm.orgId));
        return updated;
      }),
    "vm.drain": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const vm = yield* required(
          "vm",
          payload.vmId,
          () => store.vms.get(payload.vmId),
          "Check the VM id with vm.list",
        );
        const target = { type: "vm", id: payload.vmId };
        yield* authorizeCall(store, principal, "vm.drain", { orgId: vm.orgId }, vmDrain, target);
        if (!canTransition(VmState, vm.state, "draining")) {
          return yield* deny(
            principal,
            vmDrain,
            vm.orgId,
            target,
            new Conflict({
              cause: `vm "${vm.id}" is ${vm.state}; only a cordoned VM can start draining`,
              fix: "Cordon the VM first, then drain it",
            }),
          );
        }
        const replicas = yield* Effect.promise(() => store.replicas.list());
        const vms = yield* Effect.promise(() => store.vms.list());
        // planDrain marks the drain set by role, not by state, so the VM being drained is marked here.
        // VMs that are isolated from scheduling are not move targets, so they are left out of the worker list.
        const workers = vms
          .filter((v) => v.id === vm.id || !isolatesFromScheduling(v.state))
          .map((v) => (v.id === vm.id ? { ...v, roles: [...v.roles, "draining"] } : v));
        // ponytail: minAvailable has no rule in the spec yet, so 0 disables the count check; only the no-target refusal applies.
        const drainPlan = planDrain(replicas, workers, 0);
        if (!drainPlan.ok) {
          return yield* deny(
            principal,
            vmDrain,
            vm.orgId,
            target,
            new DrainWouldBreakAvailability({ cause: drainPlan.cause, fix: drainPlan.fix }),
          );
        }
        return yield* Effect.die(
          new NotImplemented({
            cause: `vm.drain: the plan has ${drainPlan.value.length} replica moves, but the moves run on the agent (T074), which is not wired`,
            fix: "Wire the agent drain operation, then set the VM to draining and execute the moves",
          }),
        );
      }),
    "vm.maintenance": missing(
      "vm.maintenance",
      "the maintenance transition returns an Operation, and Operation has no maintenance kind; the work runs on the agent (T074)",
      "Define the maintenance operation kind in the contract, then wire the agent operation",
    ),
    "vm.decommission": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const vm = yield* required(
          "vm",
          payload.vmId,
          () => store.vms.get(payload.vmId),
          "Check the VM id with vm.list",
        );
        const target = { type: "vm", id: payload.vmId };
        yield* authorizeCall(
          store,
          principal,
          "vm.decommission",
          { orgId: vm.orgId },
          vmDecommission,
          target,
        );
        if (!canTransition(VmState, vm.state, "decommissioned")) {
          return yield* deny(
            principal,
            vmDecommission,
            vm.orgId,
            target,
            new Conflict({
              cause: `vm "${vm.id}" is ${vm.state}; decommissioning needs it draining, in maintenance or unreachable`,
              fix: "Drain or put the VM in maintenance first",
            }),
          );
        }
        const replicas = yield* Effect.promise(() => store.replicas.list());
        const onVm = replicas.filter((replica) => replica.vmId === vm.id).length;
        if (onVm > 0) {
          return yield* deny(
            principal,
            vmDecommission,
            vm.orgId,
            target,
            new DrainWouldBreakAvailability({
              cause: `vm "${vm.id}" still runs ${onVm} replica(s); decommission is refused until they are moved`,
              fix: "Drain the VM with vm.drain, then decommission it",
            }),
          );
        }
        return yield* Effect.die(
          new NotImplemented({
            cause:
              "vm.decommission: the state check passed, but the wipe and certificate revocation run on the agent (T074), which is not wired",
            fix: "Wire the agent decommissionWipe operation before setting the VM to decommissioned",
          }),
        );
      }),
    "vm.createRegistrationToken": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const target = { type: "org", id: payload.orgId };
        yield* authorizeCall(
          store,
          principal,
          "vm.createRegistrationToken",
          { orgId: payload.orgId },
          vmRegistrationTokenCreate,
          target,
        );
        const expiresAt = new Date(payload.expiresAt).getTime();
        if (Number.isNaN(expiresAt)) {
          return yield* Effect.fail(
            new ValidationError({
              field: "expiresAt",
              cause: `"${payload.expiresAt}" is not a date-time`,
              fix: "Send an ISO 8601 date-time, for example 2027-01-31T00:00:00Z",
            }),
          );
        }
        const issued = createRegistrationToken({
          orgId: payload.orgId,
          roles: payload.roles,
          expiresAt,
          now: Date.now(),
        });
        if (!issued.ok) {
          return yield* Effect.fail(
            new ValidationError({
              field: "registrationToken",
              cause: issued.cause,
              fix: issued.fix,
            }),
          );
        }
        // The record holds the hash only. The plain token leaves this handler once, in the response.
        yield* Effect.promise(() => store.registrationTokens.insert(issued.value.record));
        recordSuccess(vmRegistrationTokenCreate, subject(principal, target, payload.orgId));
        return { token: issued.value.token, expiresAt: new Date(expiresAt).toISOString() };
      }),

    "domain.add": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const service = yield* required(
          "service",
          payload.serviceId,
          () => store.services.get(payload.serviceId),
          "Check the service id, or create the service first",
        );
        const id = newId();
        const target = { type: "domain", id };
        const ancestry = yield* Effect.promise(() => serviceTarget(store, service));
        yield* authorizeCall(store, principal, "domain.add", ancestry, domainAdd, target);
        const check = validateCustomHost(payload.host);
        if (!check.ok) {
          return yield* Effect.fail(
            new ValidationError({ field: "host", cause: check.cause, fix: check.fix }),
          );
        }
        const host = check.value;
        const taken = yield* Effect.promise(() => store.domains.byHost(host));
        if (taken !== undefined) {
          return yield* Effect.fail(
            new HostTaken({
              cause: `host "${host}" is already registered on the panel`,
              fix: "Use another host, or remove the existing registration first",
            }),
          );
        }
        const verificationToken = newVerificationToken();
        const txt = txtRecordFor(host, verificationToken);
        const record: DomainRecord = {
          id,
          serviceId: payload.serviceId,
          host,
          kind: "custom",
          status: "pending_verification",
          verificationToken,
          expectedTxt: `${txt.name} TXT ${txt.value}`,
        };
        yield* Effect.promise(() => store.domains.insert(record));
        recordSuccess(domainAdd, subject(principal, target, ancestry.orgId));
        return {
          id,
          serviceId: record.serviceId,
          host,
          kind: record.kind,
          status: record.status,
          expectedTxt: record.expectedTxt,
        };
      }),
    "domain.verify": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const service = yield* required(
          "service",
          payload.serviceId,
          () => store.services.get(payload.serviceId),
          "Check the service id, or create the service first",
        );
        const check = validateCustomHost(payload.host);
        if (!check.ok) {
          return yield* Effect.fail(
            new ValidationError({ field: "host", cause: check.cause, fix: check.fix }),
          );
        }
        const target = { type: "domain", id: check.value };
        const ancestry = yield* Effect.promise(() => serviceTarget(store, service));
        yield* authorizeCall(
          store,
          principal,
          "domain.verify",
          ancestry,
          localActions.domainVerify,
          target,
        );
        const record = yield* required(
          "domain",
          check.value,
          () => store.domains.byHost(check.value),
          "Add the domain with domain.add first",
        );
        if (record.serviceId !== payload.serviceId) {
          return yield* Effect.fail(
            new NotFound({
              cause: `domain "${check.value}" is not registered on service "${payload.serviceId}"`,
              fix: "Check the service id and host, or add the domain to this service",
            }),
          );
        }
        if (record.status !== "pending_verification") return toDomain(record);
        const txt = txtRecordFor(record.host, record.verificationToken);
        const lookup = yield* Effect.promise(() =>
          ports.txt(txt.name).then(
            (values) => ({ ok: true as const, values }),
            (error: unknown) => ({ ok: false as const, cause: messageOf(error) }),
          ),
        );
        if (!lookup.ok) {
          yield* Effect.logWarning("domain TXT lookup failed", {
            host: record.host,
            cause: lookup.cause,
          });
          return yield* Effect.fail(
            new NotVerified({
              cause: `the TXT lookup for ${txt.name} failed: ${lookup.cause}`,
              fix: "Check DNS for the host, then verify again",
            }),
          );
        }
        if (!lookup.values.includes(txt.value)) {
          return yield* Effect.fail(
            new NotVerified({
              cause: `no TXT record at ${txt.name} carries the verification value`,
              fix: `Add the TXT record ${txt.name} with the value ${txt.value}, wait for DNS to publish it, then verify again`,
            }),
          );
        }
        const verified: DomainRecord = { ...record, status: "verified" };
        yield* Effect.promise(() => store.domains.update(verified));
        succeed(localActions.domainVerify, subject(principal, target, ancestry.orgId));
        return toDomain(verified);
      }),
    "domain.remove": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const service = yield* required(
          "service",
          payload.serviceId,
          () => store.services.get(payload.serviceId),
          "Check the service id, or create the service first",
        );
        const check = validateCustomHost(payload.host);
        if (!check.ok) {
          return yield* Effect.fail(
            new ValidationError({ field: "host", cause: check.cause, fix: check.fix }),
          );
        }
        const target = { type: "domain", id: check.value };
        const ancestry = yield* Effect.promise(() => serviceTarget(store, service));
        yield* authorizeCall(
          store,
          principal,
          "domain.remove",
          ancestry,
          localActions.domainRemove,
          target,
        );
        const record = yield* required(
          "domain",
          check.value,
          () => store.domains.byHost(check.value),
          "Check the host with domain.add",
        );
        if (record.serviceId !== payload.serviceId) {
          return yield* Effect.fail(
            new NotFound({
              cause: `domain "${check.value}" is not registered on service "${payload.serviceId}"`,
              fix: "Check the service id and host",
            }),
          );
        }
        yield* Effect.promise(() => store.domains.remove(record.id));
        succeed(localActions.domainRemove, subject(principal, target, ancestry.orgId));
        return undefined;
      }),

    // The log store and the stream are not built. The query is validated and tenant-scoped before the refusal.
    "logs.tail": missing(
      "logs.tail",
      "no log store exists yet; observability/query.ts builds the query but nothing reads it",
      "Add the log store and stream it from logs.tail",
    ),
    "logs.query": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const service = yield* required(
          "service",
          payload.serviceId,
          () => store.services.get(payload.serviceId),
          "Check the service id, or create the service first",
        );
        const ancestry = yield* Effect.promise(() => serviceTarget(store, service));
        const now = new Date();
        const query = yield* windowQuery(store, principal, ancestry, (tenant) =>
          buildLogQuery({
            tenant,
            serviceId: service.id,
            ...(payload.releaseNumber === undefined
              ? {}
              : { release: String(payload.releaseNumber) }),
            ...(payload.replicaId === undefined ? {} : { replica: payload.replicaId }),
            from: new Date(payload.since ?? now.toISOString()),
            to: now,
            limit: 100,
          }),
        );
        return yield* Effect.die(
          new NotImplemented({
            cause: `logs.query: the query is valid (${query.window.from} to ${query.window.to}), but no log store is connected`,
            fix: "Connect the log store and read it with this query",
          }),
        );
      }),
    "metrics.query": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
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
        return yield* Effect.die(
          new NotImplemented({
            cause: `metrics.query: the window is valid (${query.window.from} to ${query.window.to}), but no metrics store is connected for series "${payload.series}"`,
            fix: "Connect the metrics store and read the series with this query",
          }),
        );
      }),

    "audit.query": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const target = { type: "audit", id: payload.orgId };
        yield* authorizeCall(
          store,
          principal,
          "audit.query",
          { orgId: payload.orgId },
          localActions.auditQuery,
          target,
        );
        if (payload.scopeType !== undefined || payload.scopeId !== undefined) {
          return yield* Effect.fail(
            new ValidationError({
              field: "scopeType",
              cause: "audit records carry no scope yet, so they cannot be filtered by scope",
              fix: "Filter by action, from and to; scope filters need the scope on each audit record first",
            }),
          );
        }
        const records = yield* Effect.promise(() => store.auditChain.list());
        const found = yield* Effect.try({
          try: () => queryAuditTrail({ records, filters: auditFilters(payload) }),
          catch: toRefusal,
        });
        return found.flatMap(toAuditEvent);
      }),
    "audit.export": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const target = { type: "audit", id: payload.orgId };
        yield* authorizeCall(
          store,
          principal,
          "audit.export",
          { orgId: payload.orgId },
          localActions.auditExport,
          target,
        );
        const from = payload.from;
        const to = payload.to;
        if (from === undefined || to === undefined) {
          return yield* Effect.fail(
            new ValidationError({
              field: "from",
              cause: "an export needs both from and to",
              fix: "Send from and to as ISO 8601 instants, for example 2026-11-01T00:00:00Z",
            }),
          );
        }
        const records = yield* Effect.promise(() => store.auditChain.list());
        // Only this organization's slice is exported; its chain is its own, so the slice verifies alone.
        const slice = recordsOfOrg(records, payload.orgId);
        // Every record of this organization needs its audit row (the row id is the chain hash). A gap in another
        // organization is not this organization's to see, and its count is not revealed here.
        const rowIds = new Set(
          (yield* Effect.promise(() => store.audit.list())).map((row) => row.id),
        );
        const missing = slice.filter(
          (record) => !rowIds.has(record.event.audit?.hash ?? ""),
        ).length;
        if (missing > 0) {
          return yield* Effect.fail(
            new Conflict({
              cause: `${missing} of this organization's audit record(s) have no audit row, so the trail cannot be checked`,
              fix: "Connect the audit store so every record of the organization is kept with its hash",
            }),
          );
        }
        const exported = yield* Effect.tryPromise({
          try: () => exportAuditTrail(slice, { from, to }),
          catch: toRefusal,
        });
        // The whole trail is checked, not only the window: a break outside the window still refuses the export.
        const verdict = exported.verification;
        if (!verdict.ok) {
          return yield* Effect.fail(
            new Conflict({
              cause: `audit chain breaks at index ${verdict.index}: ${verdict.cause}`,
              fix: verdict.fix,
            }),
          );
        }
        const fromMs = Date.parse(from);
        const toMs = Date.parse(to);
        // Only this organization's events leave the handler: the trail of other organizations is not part of the export.
        const events = slice
          .filter((record) => {
            const at = Date.parse(record.event.timestamp);
            return at >= fromMs && at <= toMs;
          })
          .flatMap(toAuditEvent);
        succeed(localActions.auditExport, subject(principal, target, payload.orgId));
        return events;
      }),
  });
};

// Handler layer for PanelRpc. Requires the store and the caller principal per request; the driver ports take their default wiring.
export const PanelHandlers = PanelRpc.toLayer(
  Effect.gen(function* () {
    const store = yield* PanelStore;
    const authenticator = yield* Authenticator;
    return buildHandlers(store, { ...defaultPorts, authenticator });
  }),
);
