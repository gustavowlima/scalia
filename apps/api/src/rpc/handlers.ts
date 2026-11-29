import {
  Conflict,
  Forbidden,
  InUse,
  LastOwner,
  NotFound,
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
import { storeFleet } from "@/agent/fleet";
import { AgentHub } from "@/agent/hub";
import type { PanelAuditAction } from "@/audit/actions";
import {
  databaseRestore,
  deployRollback,
  deployStart,
  envCreate,
  localAuditActions as localActions,
  memberRemove,
  projectCreate,
  secretReveal,
  serviceCreate,
  vmRegistrationTokenCreate,
} from "@/audit/actions";
import type { AuditFilters } from "@/audit/query";
import { exportAuditTrail, queryAuditTrail, recordsOfOrg, toAuditEvent } from "@/audit/query";
import type { AuditSubject, AuditTargetRef } from "@/audit/record";
import { recordDenial, recordSuccess } from "@/audit/record";
import { type Action, can } from "@/authz/policy";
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
import {
  DomainStore,
  type DomainStoreShape,
  TxtResolver,
  type TxtResolverShape,
} from "@/domains/custom";
import { panelStoreDomains } from "@/domains/panel-store-domains";
import { dnsTxtResolver } from "@/domains/txt-dns";
import { canRemoveMember } from "@/members/rules";
import { firstFreeIndex, PAIRS_PER_VM } from "@/network/ipam";
import { type MetricsStoreShape, unconfiguredMetricsStore } from "@/observability/metrics-store";
import {
  checkEnvironmentNameFree,
  checkProjectSlugFree,
  checkServiceNameFree,
  createEnvironment,
  createProject,
  createService,
  type Refusal,
} from "@/projects/rules";
import {
  authorizeCall,
  environmentTarget,
  listAccess,
  readAccess,
  scopeTarget,
  serviceTarget,
} from "@/rpc/access";
import { apiTokenProcedures } from "@/rpc/api-token-procedures";
import { guardDefects } from "@/rpc/defects";
import { domainProcedures } from "@/rpc/domain-procedures";
import { NotImplemented } from "@/rpc/errors";
import {
  auditCreatedPlatform,
  auditRepositorySet,
  platformFieldsOf,
  platformRefusal,
} from "@/rpc/platform-values-procedures";
import type { AuthenticatorShape, Principal } from "@/rpc/ports";
import { Authenticator, callerOf } from "@/rpc/ports";
import { updateServiceValues } from "@/rpc/service-update";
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
import { vmProcedures } from "@/rpc/vm-procedures";
import { type LogsPort, noLogs, webLogProcedures } from "@/rpc/web-logs";
import { webProcedures } from "@/rpc/web-procedures";
import { webVmProcedures } from "@/rpc/web-vm";
import { canRevealSecret } from "@/secrets/policy";
import type { SecretRecord as ModuleSecret } from "@/secrets/versions";
import { createSecretVersion, deleteSecret, readSecretValue } from "@/secrets/versions";
import type {
  StorageConnectionInput,
  StorageProbePort,
  StorageValidation,
} from "@/storage/connection";
import { removeConnection, validateStorageConnection } from "@/storage/connection";
import { VmFleet, type VmFleetShape, VmHostFailed } from "@/vms/actions";
import { unsupportedSend } from "@/vms/operations";
import { createRegistrationToken } from "@/vms/registration";

// Procedures are served by PanelRpc (packages/contracts). Each one either runs its backing modules after an authorization
// check, or dies with NotImplemented that names the missing module. Refusals of audited actions are recorded too.

// Ids are UUIDv7 because the database columns are uuid (apps/api/src/db/schema.ts).
const newId = (): string => Bun.randomUUIDv7();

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

// Maps an error thrown by a pure module to the error the procedure declares. Anything else becomes a Conflict with a fixed
// cause: the thrown text is not returned to the caller.
const toRefusal = (error: unknown): ValidationError | Conflict =>
  error instanceof ValidationError
    ? error
    : new Conflict({
        cause: "the request could not be completed",
        fix: "Check the request and the stored records, then try again",
      });

// For procedures whose payload names no organization: the caller must hold a role with the action somewhere.
// An API token counts only when it is organization-scoped: these procedures name no project, so a project token has no
// place to act from. The token's own role is what it holds.
const actionSomewhere = (store: Store, principal: Principal, action: Action) =>
  Effect.gen(function* () {
    if (principal.token !== undefined && principal.token.scope.scopeType !== "org") {
      return yield* Effect.fail(
        new Forbidden({
          cause: `API token of project "${principal.token.scope.scopeId}" does not cover this procedure, which names no project`,
          fix: "Use a token issued for the organization, or sign in to the panel",
        }),
      );
    }
    const memberships =
      principal.token === undefined
        ? yield* Effect.promise(() => store.members.ofUser(principal.userId))
        : [{ role: principal.token.role }];
    if (!memberships.some((m) => can(m.role, action))) {
      return yield* Effect.fail(
        new Forbidden({
          cause: `no role of yours allows "${action}"`,
          fix: "Ask an owner or admin of the organization for a role that includes this action",
        }),
      );
    }
  });

// A service record as the contract's Service; a scope-only record (seeded without service.create) is left out.
const toService = (service: ServiceRecord) =>
  service.envId === undefined ||
  service.name === undefined ||
  service.port === undefined ||
  service.replicas === undefined ||
  service.exposed === undefined ||
  service.healthCheck === undefined
    ? []
    : [
        {
          id: service.id,
          envId: service.envId,
          name: service.name,
          port: service.port,
          replicas: service.replicas,
          exposed: service.exposed,
          healthCheck: service.healthCheck,
        },
      ];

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
export type Ports = {
  readonly authenticator: AuthenticatorShape;
  readonly replicas: ReplicaDriver;
  readonly keys: SecretKeys;
  readonly storage: StorageProbeFactory;
  readonly restore: RestoreDriver;
  // The custom-domain store, the TXT resolver and the VM fleet. Each defaults to the adapter over the panel store, or to
  // the DNS lookup; PanelHandlers passes the Postgres and agent adapters the server builds.
  readonly domains?: DomainStoreShape | undefined;
  readonly dns?: TxtResolverShape | undefined;
  readonly fleet?: VmFleetShape | undefined;
  // Starts a verified domain's first certificate (the ACME issuance). Absent: verifying a domain only records it.
  readonly issue?: ((host: string) => Effect.Effect<void>) | undefined;
  // The agents' log windows (002-web FR-023). Absent: no window is read and logs.query finds no line.
  readonly logs?: LogsPort | undefined;
  // The metrics store (ADR-034). Absent: metrics.query is refused with the fix.
  readonly metrics?: MetricsStoreShape | undefined;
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
  restore: noRestore,
  logs: noLogs,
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

const toStorageConnection = (record: StorageRecord, dependents: ReadonlyArray<string> = []) => ({
  id: record.id,
  orgId: record.orgId,
  name: record.name,
  endpoint: record.connection.endpoint,
  bucket: record.connection.bucket,
  status: record.connection.status,
  objectLock: record.connection.objectLock,
  lastTested: record.lastTested ?? null,
  dependents: [...dependents],
});

const toDomain = (record: DomainRecord) => ({
  id: record.id,
  serviceId: record.serviceId,
  host: record.host,
  kind: record.kind,
  status: record.status,
  expectedTxt: record.expectedTxt,
  certExpiresAt: record.certExpiresAt ?? null,
});

const toRestoreJob = (record: RestoreRecord) => ({
  id: record.id,
  databaseId: record.databaseId,
  pointInTime: record.job.pointInTime.toISOString(),
  status: record.job.phase,
});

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

// Exported so the wiring tests can call a handler without the wire decode, which refuses an invalid slug before the rules run.
export const buildHandlers = (store: Store, ports: Ports) => {
  const { authenticator, replicas } = ports;
  const domains = ports.domains ?? panelStoreDomains(store);
  const dns = ports.dns ?? dnsTxtResolver;
  // Without an agent hub the certificate cannot be revoked, so a decommission is refused at that step.
  const fleet =
    ports.fleet ??
    storeFleet({
      store,
      revoke: () =>
        Effect.fail(
          new VmHostFailed({
            cause: "no agent hub is configured, so the VM's certificate cannot be revoked",
            fix: "Start the panel with the agent link configured, then decommission the VM again",
          }),
        ),
      send: unsupportedSend,
    });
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
        // The pair index is the environment's on every VM block: distinct from every other environment's (they share blocks).
        const held = yield* Effect.promise(() => store.environments.subnetAllocs());
        const pairIndex = firstFreeIndex(held, PAIRS_PER_VM);
        if (pairIndex === undefined)
          return yield* Effect.fail(
            new Conflict({
              cause: `all ${PAIRS_PER_VM} pair indexes of the VMs' blocks are taken`,
              fix: "Remove an environment that is no longer used, or add a VM block",
            }),
          );
        const environment = { id, ...draft.value };
        yield* Effect.promise(() =>
          store.environments.put({ ...environment, subnetAlloc: pairIndex }),
        );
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
        const commandRefused = platformRefusal(payload);
        if (commandRefused !== undefined) return yield* Effect.fail(commandRefused);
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
          ...platformFieldsOf(payload),
        };
        yield* Effect.promise(() =>
          store.services.put({
            ...service,
            scope: { scopeType: "project", scopeId: environment.projectId },
          }),
        );
        recordSuccess(serviceCreate, subject(principal, target, ancestry.orgId));
        auditCreatedPlatform(subject(principal, target, ancestry.orgId), payload);
        return service;
      }),
    "service.update": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        return yield* updateServiceValues(store, principal, payload, toService);
      }),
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
          // Spec 003 (FR-001): the repository the digest belongs to.
          imageRepository: payload.repository,
        };
        yield* Effect.promise(() => store.releases.put(release));
        auditRepositorySet(subject(principal, target, ancestry.orgId));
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
                  cause: `secret "${payload.name}" could not be opened`,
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
          lastTested: new Date().toISOString(),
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
        const lastTested = new Date().toISOString();
        if (!validation.ok) {
          yield* Effect.promise(() => store.storage.put({ ...record, lastTested }));
          return yield* deny(
            principal,
            localActions.storageConnect,
            record.orgId,
            target,
            storageRefusal(validation),
          );
        }
        yield* Effect.promise(() =>
          store.storage.put({ ...record, connection: validation.value, lastTested }),
        );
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
        return yield* Effect.promise(() =>
          Promise.all(
            records.map(async (record) =>
              toStorageConnection(
                record,
                (await store.databases.usingStorage(record.id)).map((database) => database.id),
              ),
            ),
          ),
        );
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

    // Lists added by spec 002-web (contracts/panel-rpc.md). A caller with no role on the resource gets NotFound (FR-047).
    "service.list": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const ancestry = yield* Effect.promise(() => environmentTarget(store, payload.envId));
        yield* listAccess(store, principal, "service.list", ancestry, "environment", payload.envId);
        const services = yield* Effect.promise(() => store.services.list(payload.envId));
        return services.flatMap(toService);
      }),
    "domain.list": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const service = yield* required(
          "service",
          payload.serviceId,
          () => store.services.get(payload.serviceId),
          "Check the service id with service.list",
        );
        const ancestry = yield* Effect.promise(() => serviceTarget(store, service));
        yield* listAccess(store, principal, "domain.list", ancestry, "service", service.id);
        const domains = yield* Effect.promise(() => store.domains.list(service.id));
        return domains.map(toDomain);
      }),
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
        return databases.map((database) => ({
          id: database.id,
          envId: database.envId,
          version: database.version,
          sizeClass: database.sizeClass,
          storageId: database.storageId,
          status: database.status,
          lastBackupAt: database.lastBackupAt ?? null,
          walLagS: database.walLagS ?? null,
          consumers: [...(database.consumers ?? [])],
        }));
      }),
    "member.list": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const scope = { scopeType: payload.scope, scopeId: payload.id };
        const ancestry = yield* Effect.promise(() => scopeTarget(store, scope));
        yield* listAccess(store, principal, "member.list", ancestry, payload.scope, payload.id);
        const members = yield* Effect.promise(() => store.members.list(scope));
        return yield* Effect.promise(() =>
          Promise.all(
            members.map(async (member) => {
              const person = await store.people.byId(member.userId);
              return person === undefined ? member : { ...member, name: person.name };
            }),
          ),
        );
      }),
    "person.findByEmail": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        yield* actionSomewhere(store, principal, "manage");
        return yield* required(
          "person",
          payload.email,
          () => store.people.byEmail(payload.email),
          "Ask the person to sign in once, then search again",
        );
      }),
    // The resource is an environment or a service; its operations are those that target it.
    "operation.list": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const service = yield* Effect.promise(() => store.services.get(payload.resourceId));
        const ancestry = yield* Effect.promise(() =>
          service === undefined
            ? environmentTarget(store, payload.resourceId)
            : serviceTarget(store, service),
        );
        yield* listAccess(
          store,
          principal,
          "operation.list",
          ancestry,
          "resource",
          payload.resourceId,
        );
        const operations = yield* Effect.promise(() => store.operations.list(payload.resourceId));
        // Active first: a finished operation is "done" or "rolled_back".
        const finished = (phase: string) => phase === "done" || phase === "rolled_back";
        return [...operations]
          .sort((a, b) => Number(finished(a.phase)) - Number(finished(b.phase)))
          .map((operation) => ({
            id: operation.id,
            kind: operation.kind,
            targetId: operation.targetId,
            phase: operation.phase,
          }));
      }),
    "restore.list": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        // Admin+ is checked first, so a viewer learns nothing about which databases exist.
        yield* actionSomewhere(store, principal, "manage");
        const database = yield* required(
          "database",
          payload.databaseId,
          () => store.databases.get(payload.databaseId),
          "Check the database id with database.list",
        );
        const ancestry = yield* Effect.promise(() => environmentTarget(store, database.envId));
        yield* listAccess(store, principal, "restore.list", ancestry, "database", database.id);
        const restores = yield* Effect.promise(() => store.restores.list(database.id));
        return restores.map(toRestoreJob);
      }),
    "vm.maintenanceExit": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const vm = yield* required(
          "vm",
          payload.vmId,
          () => store.vms.get(payload.vmId),
          "Check the VM id with vm.list",
        );
        yield* readAccess(store, principal, "vm.maintenanceExit", { orgId: vm.orgId });
        if (vm.state !== "maintenance" || !canTransition(VmState, vm.state, "ready")) {
          return yield* Effect.fail(
            new Conflict({
              cause: `vm "${vm.id}" is ${vm.state}; only a VM in maintenance can leave it`,
              fix: "Check the VM state with vm.get",
            }),
          );
        }
        const updated = { ...vm, state: "ready" as const };
        yield* Effect.promise(() => store.vms.put(updated));
        return updated;
      }),
    ...apiTokenProcedures(store, authenticator),
    ...webProcedures(store, authenticator, ports.metrics ?? unconfiguredMetricsStore),
    ...webLogProcedures(store, authenticator, ports.logs ?? noLogs),
    ...webVmProcedures(store, authenticator),
    ...domainProcedures(store, authenticator, { domains, dns, issue: ports.issue }),
    ...vmProcedures(store, authenticator, fleet),
  });
};

// Handler layer for PanelRpc. Requires the store and the caller principal per request; the driver ports take their default wiring.
// Overrides apply to the default ports only in tests and the e2e harness (apps/api/test/support). Production passes none.
export const panelHandlers = (
  overrides: Partial<Pick<Ports, "replicas" | "issue" | "metrics">> = {},
) =>
  PanelRpc.toLayer(
    Effect.gen(function* () {
      const store = yield* PanelStore;
      const authenticator = yield* Authenticator;
      const domains = yield* DomainStore;
      const dns = yield* TxtResolver;
      const fleet = yield* VmFleet;
      const hub = yield* AgentHub;
      return guardDefects(
        buildHandlers(store, {
          ...defaultPorts,
          ...overrides,
          authenticator,
          domains,
          dns,
          fleet,
          logs: { read: hub.readLogs },
        }),
      );
    }),
  );

export const PanelHandlers = panelHandlers();
