import { Forbidden, type PanelRpcs } from "@scalia/contracts";
import { type Action, authorize, type Role } from "@/authz/policy";

// Every procedure of the panel group maps to the action it needs and the scope it is checked at.
// Adding a procedure to PanelRpc without an entry here is a compile error (Record over the tag union).
export type ProcedureTag = PanelRpcs["_tag"];

// Ordered from broadest to narrowest. A scope requires the target to carry every id up to it.
export type Scope = "organization" | "project" | "environment" | "service";

export type ProcedureRule = { readonly action: Action; readonly scope: Scope };

// Target = ancestry of the resource the procedure touches. The caller resolves it from the payload.
export type Target = {
  readonly orgId: string;
  readonly projectId?: string;
  readonly environmentId?: string;
  readonly serviceId?: string;
};

// A role granted on the organization or on one project. Organization grants cover all its projects.
export type Grant = {
  readonly scopeType: "org" | "project";
  readonly scopeId: string;
  readonly role: Role;
};

export type Principal = { readonly grants: ReadonlyArray<Grant> };

const REQUIRED_IDS: Record<Scope, ReadonlyArray<keyof Target>> = {
  organization: ["orgId"],
  project: ["orgId", "projectId"],
  environment: ["orgId", "projectId", "environmentId"],
  service: ["orgId", "projectId", "environmentId", "serviceId"],
};

// Dual-scope procedures (secret.*, member.*, apiToken.*, audit.*) use organization: the payload may
// address a project, in which case the rpc layer also passes projectId and project grants apply.
export const PROCEDURE_RULES: Record<ProcedureTag, ProcedureRule> = {
  "org.get": { action: "read", scope: "organization" },

  "project.list": { action: "read", scope: "organization" },
  "project.create": { action: "manage", scope: "organization" },

  "env.list": { action: "read", scope: "project" },
  "env.create": { action: "manage", scope: "project" },

  "service.get": { action: "read", scope: "service" },
  "service.create": { action: "manage", scope: "environment" },
  "service.update": { action: "manage", scope: "service" },

  "member.set": { action: "manage", scope: "organization" },
  "member.remove": { action: "manage", scope: "organization" },

  "apiToken.create": { action: "manage", scope: "organization" },
  "apiToken.revoke": { action: "manage", scope: "organization" },

  "deploy.start": { action: "deploy", scope: "service" },
  "release.list": { action: "read", scope: "service" },
  "deploy.rollback": { action: "rollback", scope: "service" },
  "operation.watch": { action: "read", scope: "organization" },

  "secret.list": { action: "read", scope: "organization" },
  "secret.set": { action: "manage", scope: "organization" },
  "secret.delete": { action: "manage", scope: "organization" },
  "secret.reveal": { action: "reveal-secret", scope: "organization" },

  "storage.connect": { action: "manage", scope: "organization" },
  "storage.validate": { action: "manage", scope: "organization" },
  "storage.list": { action: "read", scope: "organization" },
  "storage.remove": { action: "manage", scope: "organization" },

  "database.create": { action: "manage", scope: "environment" },
  "database.get": { action: "read", scope: "environment" },
  "database.delete": { action: "manage", scope: "environment" },
  "database.restore": { action: "manage", scope: "environment" },
  "restore.confirm": { action: "manage", scope: "environment" },
  "restore.discard": { action: "manage", scope: "environment" },

  "vm.list": { action: "read", scope: "organization" },
  "vm.get": { action: "read", scope: "organization" },
  "vm.cordon": { action: "manage", scope: "organization" },
  "vm.uncordon": { action: "manage", scope: "organization" },
  "vm.drain": { action: "manage", scope: "organization" },
  "vm.maintenance": { action: "manage", scope: "organization" },
  "vm.decommission": { action: "manage", scope: "organization" },
  "vm.createRegistrationToken": { action: "manage", scope: "organization" },

  "domain.add": { action: "manage", scope: "service" },
  "domain.verify": { action: "manage", scope: "service" },
  "domain.remove": { action: "manage", scope: "service" },

  "logs.tail": { action: "read", scope: "service" },
  "logs.query": { action: "read", scope: "service" },
  "metrics.query": { action: "read", scope: "service" },

  "audit.query": { action: "view-audit", scope: "organization" },
  "audit.export": { action: "view-audit", scope: "organization" },
};

const ruleFor = (tag: ProcedureTag): ProcedureRule | undefined =>
  Object.hasOwn(PROCEDURE_RULES, tag) ? PROCEDURE_RULES[tag] : undefined;

const roleFor = (principal: Principal, target: Target): ReadonlyArray<Role> =>
  principal.grants
    .filter(
      (grant) =>
        (grant.scopeType === "org" && grant.scopeId === target.orgId) ||
        (grant.scopeType === "project" && grant.scopeId === target.projectId),
    )
    .map((grant) => grant.role);

// Returns null when allowed, otherwise a Forbidden with cause and fix. Default deny: a procedure
// without a rule, a target without the ids its scope needs, or a principal without a role is refused.
export const authorizeProcedure = (
  tag: ProcedureTag,
  principal: Principal,
  target: Target,
): Forbidden | null => {
  const rule = ruleFor(tag);
  if (rule === undefined)
    return new Forbidden({
      cause: `procedure "${tag}" has no authorization rule`,
      fix: "Add an entry for this procedure in apps/api/src/authz/procedures.ts",
    });

  const missing = REQUIRED_IDS[rule.scope].find((key) => !target[key]);
  if (missing !== undefined)
    return new Forbidden({
      cause: `target lacks "${missing}", required by scope "${rule.scope}" of procedure "${tag}"`,
      fix: "Resolve the full ancestry (organization, project, environment, service) of the resource before authorizing",
    });

  const noRole = () =>
    new Forbidden({
      cause: `no role on organization "${target.orgId}" or on its project "${target.projectId ?? "-"}"`,
      fix: "Ask an owner or admin of the organization or project to grant you a role",
    });

  const roles = roleFor(principal, target);
  if (roles.length === 0) return noRole();

  // Any applicable role that grants the action is enough; otherwise report the first refusal.
  const decisions = roles.map((role) => authorize(role, rule.action));
  if (decisions.includes(null)) return null;
  return decisions[0] ?? noRole();
};
