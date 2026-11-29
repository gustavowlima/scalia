import { Forbidden } from "@scalia/contracts";

export const ROLES = ["owner", "admin", "deployer", "viewer", "secret-reader"] as const;
export const ACTIONS = [
  "read",
  "deploy",
  "rollback",
  "reveal-secret",
  "manage",
  "view-audit",
] as const;

export type Role = (typeof ROLES)[number];
export type Action = (typeof ACTIONS)[number];

// Every role must be listed for every action (enforced by the type, see authz.test.ts).
const GRANTS: Record<Role, ReadonlyArray<Action>> = {
  owner: ["read", "deploy", "rollback", "reveal-secret", "manage", "view-audit"],
  admin: ["read", "deploy", "rollback", "reveal-secret", "manage", "view-audit"],
  deployer: ["read", "deploy", "rollback"],
  viewer: ["read"],
  "secret-reader": ["read", "reveal-secret"],
};

export const can = (role: Role, action: Action): boolean => GRANTS[role].includes(action);

export const authorize = (role: Role, action: Action): Forbidden | null =>
  can(role, action)
    ? null
    : new Forbidden({
        cause: `role "${role}" is not allowed to "${action}"`,
        fix: "Ask an owner or admin of the organization or project for a role that includes this action",
      });

// A token's role applies only while its owner's role covers every action the token's role grants (FR-043): demoting the
// owner also narrows the tokens the owner created.
export const coversRole = (ownerRole: Role, tokenRole: Role): boolean =>
  ACTIONS.every((action) => !can(tokenRole, action) || can(ownerRole, action));
