import {
  Conflict,
  DrainWouldBreakAvailability,
  ExpiryRequired,
  HostTaken,
  LastOwner,
  NotFound,
  PanelRpc,
  RecentMfaRequired,
  ReleaseNotRetained,
  ValidationError,
} from "@scalia/contracts";
import { canTransition, classLimits, DEFAULT_RESOURCE_CLASS, VmState } from "@scalia/domain";
import { Effect } from "effect";
import type { PanelAuditAction } from "@/audit/actions";
import {
  apiTokenCreate,
  deployRollback,
  deployStart,
  domainAdd,
  envCreate,
  memberRemove,
  projectCreate,
  secretReveal,
  serviceCreate,
  vmDecommission,
  vmDrain,
  vmRegistrationTokenCreate,
} from "@/audit/actions";
import type { AuditSubject, AuditTargetRef } from "@/audit/record";
import { recordDenial, recordSuccess } from "@/audit/record";
import { can } from "@/authz/policy";
import { authorizeProcedure, type Grant, type ProcedureTag, type Target } from "@/authz/procedures";
import type { Steps } from "@/deploy/operation";
import { resume } from "@/deploy/operation";
import { keepReleases, rollbackTarget } from "@/deploy/release";
import { newVerificationToken, txtRecordFor, validateCustomHost } from "@/domains/custom";
import { canRemoveMember, createApiTokenExpiry, hashApiToken } from "@/members/rules";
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
import type { AuthenticatorShape, DeployDriver, Principal } from "@/rpc/ports";
import { Authenticator, callerOf, DeployDriverPort } from "@/rpc/ports";
import type { DomainRecord, Scope, ServiceRecord, Store, StoredOperation } from "@/rpc/store";
import { PanelStore } from "@/rpc/store";
import { canRevealSecret } from "@/secrets/policy";
import { planDrain } from "@/vms/drain";
import { createRegistrationToken } from "@/vms/registration";

// Procedures are served by PanelRpc (packages/contracts). Each one either runs its backing modules after an authorization
// check, or dies with NotImplemented that names the missing module. Rule refusals of audited actions are recorded too.

const DAY_MS = 86_400_000;

// Ids are UUIDv7 because the database columns are uuid (apps/api/src/db/schema.ts).
const newId = (): string => Bun.randomUUIDv7();

const subject = (principal: Principal, target: AuditTargetRef): AuditSubject => ({
  actor: { type: "user", id: principal.userId },
  target,
});

// A refusal of an audited action: recorded with its reason, then returned to the caller.
const deny = <E extends { readonly cause: string }>(
  principal: Principal,
  audited: PanelAuditAction,
  target: AuditTargetRef,
  error: E,
) => {
  recordDenial(audited, subject(principal, target), error.cause);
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
  audited: PanelAuditAction,
  auditTarget: AuditTargetRef,
) =>
  Effect.gen(function* () {
    const grants = yield* Effect.promise(() => grantsOf(store, principal.userId, target));
    const refusal = authorizeProcedure(tag, { grants }, target);
    if (refusal !== null) return yield* deny(principal, audited, auditTarget, refusal);
    return grants;
  });

// Writes the operation record, runs the forward steps through the engine, and returns the final phase.
const runEngine = (
  store: Store,
  steps: Steps,
  operation: Omit<StoredOperation, "phase" | "completedSteps">,
) =>
  Effect.gen(function* () {
    yield* Effect.promise(() =>
      store.operations.put({ ...operation, phase: "pending", completedSteps: [] }),
    );
    return yield* Effect.promise(() =>
      resume(
        { id: operation.id, phase: "pending", completedSteps: [] },
        {
          steps,
          ledger: new Map(),
          persist: (record) => store.operations.put({ ...record, ...operation }),
        },
      ),
    );
  });

const missing = (procedure: string, cause: string, fix: string) => () =>
  Effect.die(new NotImplemented({ cause: `${procedure}: ${cause}`, fix }));

// Exported so the wiring tests can call a handler without the wire decode, which refuses an invalid slug before the rules run.
export const buildHandlers = (
  store: Store,
  driver: DeployDriver,
  authenticator: AuthenticatorShape,
) =>
  PanelRpc.of({
    "org.get": missing(
      "org.get",
      "no org store or org module exists yet",
      "Add the org record and its read path",
    ),
    "project.list": missing(
      "project.list",
      "no project read path exists yet (store.projects.list is ready)",
      "Add the project read handler over store.projects",
    ),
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
        recordSuccess(projectCreate, subject(principal, target));
        return project;
      }),

    "env.list": missing(
      "env.list",
      "no environment read path exists yet (store.environments.list is ready)",
      "Add the environment read handler over store.environments",
    ),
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
        recordSuccess(envCreate, subject(principal, target));
        return environment;
      }),

    "service.get": missing(
      "service.get",
      "no service read path exists yet (store.services.get is ready)",
      "Add the service read handler, returning the config fields stored by service.create",
    ),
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
        recordSuccess(serviceCreate, subject(principal, target));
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
            target,
            new LastOwner({ cause: verdict.cause, fix: verdict.fix }),
          );
        }
        yield* Effect.promise(() => store.members.remove(removed.id));
        recordSuccess(memberRemove, subject(principal, target));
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
        recordSuccess(apiTokenCreate, subject(principal, target));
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
        const operation = {
          id: newId(),
          kind: "deploy" as const,
          targetId: payload.serviceId,
        };
        const result = yield* runEngine(
          store,
          driver.steps(payload.serviceId, payload.imageDigest),
          operation,
        );
        if (result.ok) {
          recordSuccess(deployStart, subject(principal, target));
        } else {
          // ponytail: audit/record.ts has no failure outcome, so a deploy that rolled back is logged here, not audited.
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
          targetId: payload.serviceId,
          phase: result.phase,
        };
      }),

    "release.list": missing(
      "release.list",
      "release records are stored, but no list handler is written yet",
      "Write the read handler over store.releases",
    ),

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
        const operation = {
          id: newId(),
          kind: "rollback" as const,
          targetId: payload.serviceId,
        };
        const result = yield* runEngine(
          store,
          driver.steps(payload.serviceId, requested.imageDigest),
          operation,
        );
        if (result.ok) {
          recordSuccess(deployRollback, subject(principal, target));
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

    "secret.list": missing(
      "secret.list",
      "no secret store exists yet (T054)",
      "Build the secret store on apps/api/src/secrets/versions.ts first",
    ),
    "secret.set": missing(
      "secret.set",
      "no secret store exists yet (T054)",
      "Build the secret store on apps/api/src/secrets/versions.ts first",
    ),
    "secret.delete": missing(
      "secret.delete",
      "no secret store exists yet (T054)",
      "Build the secret store on apps/api/src/secrets/versions.ts first",
    ),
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
            target,
            new RecentMfaRequired({
              cause: decision.refusal.cause,
              fix: decision.refusal.fix,
            }),
          );
        }
        return yield* Effect.die(
          new NotImplemented({
            cause:
              "secret.reveal: the role and two-factor gate passed, but no secret store or data key exists yet (T054)",
            fix: "Build the secret store with envelope encryption, then read the pinned version with readSecretValue",
          }),
        );
      }),

    "storage.connect": missing(
      "storage.connect",
      "no storage connection store or module exists yet",
      "Add the storage connection record and its connection test",
    ),
    "storage.validate": missing(
      "storage.validate",
      "no storage connection test exists yet",
      "Add the storage connection test",
    ),
    "storage.list": missing(
      "storage.list",
      "no storage connection store exists yet",
      "Add the storage connection read path",
    ),
    "storage.remove": missing(
      "storage.remove",
      "no storage connection store exists yet",
      "Add the storage connection delete with its in-use check",
    ),

    "database.create": missing(
      "database.create",
      "no managed database module exists yet; databases/monitor.ts only evaluates backup health",
      "Add the managed database module and its provisioning path",
    ),
    "database.get": missing(
      "database.get",
      "no managed database store exists yet",
      "Add the managed database record and its read path",
    ),
    "database.delete": missing(
      "database.delete",
      "no managed database store exists yet",
      "Add the managed database delete path",
    ),
    "database.restore": missing(
      "database.restore",
      "no restore job module exists yet (RestoreStatus is defined in packages/domain)",
      "Add the restore job module and its point-in-time window check",
    ),
    "restore.confirm": missing(
      "restore.confirm",
      "no restore job module exists yet",
      "Add the restore job module",
    ),
    "restore.discard": missing(
      "restore.discard",
      "no restore job module exists yet",
      "Add the restore job module",
    ),

    "vm.list": missing("vm.list", "no VM read handler is written yet", "Write it over store.vms"),
    "vm.get": missing("vm.get", "no VM read handler is written yet", "Write it over store.vms"),
    "vm.cordon": missing(
      "vm.cordon",
      "audit/actions.ts has no vm.cordon action, so its refusals cannot be recorded with recordDenial; the VmState check is ready",
      "Add vm.cordon and vm.uncordon to audit/actions.ts, then wire the handler",
    ),
    "vm.uncordon": missing(
      "vm.uncordon",
      "audit/actions.ts has no vm.uncordon action, so its refusals cannot be recorded with recordDenial",
      "Add vm.cordon and vm.uncordon to audit/actions.ts, then wire the handler",
    ),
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
        const workers = vms.map((v) =>
          v.id === vm.id ? { ...v, roles: [...v.roles, "draining"] } : v,
        );
        // ponytail: minAvailable has no rule in the spec yet, so 0 disables the count check; only the no-target refusal applies.
        const plan = planDrain(replicas, workers, 0);
        if (!plan.ok) {
          return yield* deny(
            principal,
            vmDrain,
            target,
            new DrainWouldBreakAvailability({ cause: plan.cause, fix: plan.fix }),
          );
        }
        return yield* Effect.die(
          new NotImplemented({
            cause: `vm.drain: the plan has ${plan.value.length} replica moves, but the moves run on the agent (T074), which is not wired`,
            fix: "Wire the agent drain operation, then set the VM to draining and execute the moves",
          }),
        );
      }),
    "vm.maintenance": missing(
      "vm.maintenance",
      "no maintenance rule or agent operation exists yet",
      "Define the maintenance transition with the agent operation (T074)",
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
            target,
            new Conflict({
              cause: `vm "${vm.id}" is ${vm.state}; decommissioning needs it draining, in maintenance or unreachable`,
              fix: "Drain or put the VM in maintenance first",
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
        recordSuccess(vmRegistrationTokenCreate, subject(principal, target));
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
        recordSuccess(domainAdd, subject(principal, target));
        return {
          id,
          serviceId: record.serviceId,
          host,
          kind: record.kind,
          status: record.status,
          expectedTxt: record.expectedTxt,
        };
      }),
    "domain.verify": missing(
      "domain.verify",
      "no DNS TXT lookup exists yet; txtRecordFor only builds the expected record",
      "Add a DNS resolver port, then compare the TXT value and move the domain to verified",
    ),
    "domain.remove": missing(
      "domain.remove",
      "no domain delete write exists yet",
      "Add the domain delete with its certificate cleanup",
    ),

    "logs.tail": missing(
      "logs.tail",
      "no log store exists yet",
      "Add the log store and stream it from logs.tail",
    ),
    "logs.query": missing(
      "logs.query",
      "no log store exists yet",
      "Add the log store and query path",
    ),
    "metrics.query": missing(
      "metrics.query",
      "no metrics store exists yet",
      "Add the metrics store and query path",
    ),

    "audit.query": missing(
      "audit.query",
      "audit/actions.ts has no audit-query action, so a denied query cannot be recorded with recordDenial; store.audit.list is ready",
      "Add an audit-query action to audit/actions.ts, then filter store.audit.list in the handler",
    ),
    "audit.export": missing(
      "audit.export",
      "the spec does not define an export format",
      "Define the export format in the spec, then add the handler",
    ),
  });

// Handler layer for PanelRpc. Requires the store and the deploy driver; the caller principal comes per request.
export const PanelHandlers = PanelRpc.toLayer(
  Effect.gen(function* () {
    const store = yield* PanelStore;
    const driver = yield* DeployDriverPort;
    const authenticator = yield* Authenticator;
    return buildHandlers(store, driver, authenticator);
  }),
);
