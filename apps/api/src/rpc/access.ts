// Access checks the RPC handlers share: the ancestry of a resource, the caller's roles on it, and the refusal each check returns.
// Every check reads its grants from the store and asks the authorization rule (authz/procedures.ts); nothing here decides a rule itself.
import { Conflict, NotFound, ValidationError } from "@scalia/contracts";
import { Effect } from "effect";
import type { localAuditActions as localActions, PanelAuditAction } from "@/audit/actions";
import type { AuditSubject, AuditTargetRef } from "@/audit/record";
import { recordDenial } from "@/audit/record";
import {
  type Principal as AuthzPrincipal,
  authorizeProcedure,
  type Grant,
  type ProcedureTag,
  type RuleTag,
  type Target,
} from "@/authz/procedures";
import type { ObservabilityQuery } from "@/observability/query";
import type { Tenant } from "@/observability/tenant";
import { tenantFor } from "@/observability/tenant";
import type { Principal } from "@/rpc/ports";
import type { Scope, ServiceRecord, Store } from "@/rpc/store";

// audit/actions.ts has no entry for these names yet, so they are defined here. Move them there, then widen
// PanelAuditAction (audit/record.ts takes only that union) and drop the cast in panelAction.
export type LocalAction = (typeof localActions)[keyof typeof localActions];
export type AnyAction = PanelAuditAction | LocalAction;
// The local actions are DefinedAuditAction values with their own names; record.ts only calls them, so the cast is safe at runtime.
export const panelAction = (action: AnyAction): PanelAuditAction => action as PanelAuditAction;
export const subject = (
  principal: Principal,
  target: AuditTargetRef,
  orgId: string,
): AuditSubject => ({
  actor: { type: "user", id: principal.userId },
  target,
  orgId,
});

// A refusal of an audited action: recorded with its reason, then returned to the caller.
export const deny = <E extends { readonly cause: string }>(
  principal: Principal,
  audited: AnyAction,
  orgId: string,
  target: AuditTargetRef,
  error: E,
) => {
  recordDenial(panelAction(audited), subject(principal, target, orgId), error.cause);
  return Effect.fail(error);
};

export const required = <A>(
  kind: string,
  id: string,
  load: () => Promise<A | undefined>,
  fix: string,
) =>
  Effect.gen(function* () {
    const found = yield* Effect.promise(load);
    if (found === undefined) {
      return yield* Effect.fail(new NotFound({ cause: `${kind} "${id}" does not exist`, fix }));
    }
    return found;
  });

// Maps an error thrown by a pure module to the error the procedure declares. Anything else becomes a Conflict with a fixed
// cause: the thrown text is not returned to the caller.
export const toRefusal = (error: unknown): ValidationError | Conflict =>
  error instanceof ValidationError
    ? error
    : new Conflict({
        cause: "the request could not be completed",
        fix: "Check the request and the stored records, then try again",
      });

// Ancestry of a scope, read from the store. An id the store does not know stays empty, which authorizeProcedure refuses.
export const scopeTarget = async (store: Store, scope: Scope): Promise<Target> => {
  if (scope.scopeType === "org") return { orgId: scope.scopeId };
  if (scope.scopeType === "service") {
    const service = await store.services.get(scope.scopeId);
    return service?.envId === undefined ? { orgId: "" } : serviceTarget(store, service);
  }
  const project = await store.projects.get(scope.scopeId);
  return { orgId: project?.orgId ?? "", projectId: scope.scopeId };
};

export const projectTarget = async (store: Store, projectId: string): Promise<Target> => {
  const project = await store.projects.get(projectId);
  return { orgId: project?.orgId ?? "", projectId };
};

export const environmentTarget = async (store: Store, environmentId: string): Promise<Target> => {
  const environment = await store.environments.get(environmentId);
  if (environment === undefined) return { orgId: "", environmentId };
  return { ...(await projectTarget(store, environment.projectId)), environmentId };
};

export const serviceTarget = async (store: Store, service: ServiceRecord): Promise<Target> => {
  if (service.envId === undefined) return { orgId: "", serviceId: service.id };
  return { ...(await environmentTarget(store, service.envId)), serviceId: service.id };
};

// The caller's roles on the target's organization and project: the only grants authorizeProcedure reads for that target.
export const grantsOf = async (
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

// The input the authorization rule reads for one call. A session gets its memberships on the target. An API token gets
// only its own role on its own scope, and the rule refuses a target outside that scope (authz/procedures.ts).
export const authzPrincipal = async (
  store: Store,
  principal: Principal,
  target: Target,
): Promise<AuthzPrincipal> => {
  if (principal.token === undefined)
    return { grants: await grantsOf(store, principal.userId, target) };
  const { role, scope } = principal.token;
  return {
    grants: [{ scopeType: scope.scopeType, scopeId: scope.scopeId, role }],
    tokenScope: scope,
  };
};

// Runs the procedure's rule on the target's ancestry. A refusal is recorded as a denial, then returned. Returns the caller's grants.
export const authorizeCall = (
  store: Store,
  principal: Principal,
  tag: ProcedureTag,
  target: Target,
  audited: AnyAction,
  auditTarget: AuditTargetRef,
) =>
  Effect.gen(function* () {
    const authz = yield* Effect.promise(() => authzPrincipal(store, principal, target));
    const refusal = authorizeProcedure(tag, authz, target);
    if (refusal !== null)
      return yield* deny(principal, audited, target.orgId, auditTarget, refusal);
    return authz.grants;
  });

// Read procedures without an audited action: refused with the rule's Forbidden, not recorded.
export const readAccess = (store: Store, principal: Principal, tag: RuleTag, target: Target) =>
  Effect.gen(function* () {
    const authz = yield* Effect.promise(() => authzPrincipal(store, principal, target));
    const refusal = authorizeProcedure(tag, authz, target);
    if (refusal !== null) return yield* Effect.fail(refusal);
    return authz.grants;
  });

// Read access for the 002-web lists. A caller with no role on the resource's organization or project gets NotFound,
// the same answer as a resource that does not exist (FR-047). A caller with a role that lacks the action gets Forbidden.
export const listAccess = (
  store: Store,
  principal: Principal,
  tag: ProcedureTag,
  target: Target,
  kind: string,
  id: string,
) =>
  Effect.gen(function* () {
    const authz = yield* Effect.promise(() => authzPrincipal(store, principal, target));
    if (target.orgId === "" || authz.grants.length === 0) {
      return yield* Effect.fail(
        new NotFound({ cause: `${kind} "${id}" does not exist`, fix: `Check the ${kind} id` }),
      );
    }
    const refusal = authorizeProcedure(tag, authz, target);
    if (refusal !== null) return yield* Effect.fail(refusal);
    return authz.grants;
  });

// Observability reads: the tenant comes from the principal, the window from the request. The store read itself is not built yet.
export const windowQuery = (
  store: Store,
  principal: Principal,
  ancestry: Target,
  build: (tenant: Tenant) => ObservabilityQuery,
) =>
  Effect.gen(function* () {
    const authz = yield* Effect.promise(() => authzPrincipal(store, principal, ancestry));
    const tenant = tenantFor(authz, ancestry);
    if (!("orgId" in tenant)) return yield* Effect.fail(tenant);
    return yield* Effect.try({ try: () => build(tenant), catch: toRefusal });
  });
