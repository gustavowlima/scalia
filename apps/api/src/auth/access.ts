import { createAccessControl } from "better-auth/plugins/access";
import { adminAc, defaultStatements, ownerAc } from "better-auth/plugins/organization/access";
import { ACTIONS, type Action, can, type Role } from "@/authz/policy";

// Better Auth decides only its own organization endpoints (members, invitations, organization settings).
// Panel actions are checked in authz/procedures.ts, so Better Auth gets one resource, "panel", that mirrors policy.ts.
const statement = { ...defaultStatements, panel: ACTIONS } as const;

export const ac = createAccessControl(statement);

// Derived from policy.ts, so a change to the role grants there changes the organization roles too.
const panelGrants = (role: Role) => ({
  panel: ACTIONS.filter((action): action is Action => can(role, action)),
});

// Owner and admin keep Better Auth's organization rights; the other roles get panel actions only,
// so they cannot manage members or invitations through Better Auth.
export const roles = {
  owner: ac.newRole({ ...ownerAc.statements, ...panelGrants("owner") }),
  admin: ac.newRole({ ...adminAc.statements, ...panelGrants("admin") }),
  deployer: ac.newRole(panelGrants("deployer")),
  viewer: ac.newRole(panelGrants("viewer")),
  "secret-reader": ac.newRole(panelGrants("secret-reader")),
};
