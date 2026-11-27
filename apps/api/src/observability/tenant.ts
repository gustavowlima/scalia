import { Forbidden } from "@scalia/contracts";
import type { Principal, Target } from "@/authz/procedures";
import { authorizeProcedure } from "@/authz/procedures";

// The tenant of an observability read is the organization the principal belongs to (T079).
// Nothing in the request body can name it: tenantFor reads only the ids of the requested scope,
// and any other field on the object it receives (for example a tenantId sent by a client) is ignored.
export type Tenant = { readonly orgId: string };

// The principal shape carries no project-to-organization mapping, so a project-only grant cannot prove
// membership of the project's organization. Such a principal is refused here, not guessed into a tenant.
export const tenantFor = (principal: Principal, requestedScope: Target): Tenant | Forbidden => {
  const orgId = requestedScope.orgId;
  if (orgId === "")
    return new Forbidden({
      cause: "the requested scope names no organization",
      fix: "Send the organization, project, environment and service ids of the resource you read",
    });

  const member = principal.grants.some(
    (grant) => grant.scopeType === "org" && grant.scopeId === orgId,
  );
  if (!member)
    return new Forbidden({
      cause: `principal is not a member of organization "${orgId}"`,
      fix: "Request a scope inside an organization you belong to, or ask an owner or admin to add you",
    });

  // Reuses the panel's RBAC table: the read of a service's logs and metrics needs the "read" action.
  const denied = authorizeProcedure("logs.query", principal, requestedScope);
  if (denied) return denied;

  return { orgId };
};
