# authz
keywords: authz, rbac, role, permission, policy, procedure, deny
status: active
updated: 2026-11-27

## current

- Roles: owner, admin, deployer, viewer, secret-reader. Actions: read, deploy, rollback, reveal-secret, manage, view-audit. The grant matrix is in `apps/api/src/authz/policy.ts`.
- Each panel RPC procedure maps to an action and a scope in `apps/api/src/authz/procedures.ts` (`PROCEDURE_RULES`). The map is typed over the RPC tags, so a procedure with no rule does not compile.
- Scopes are organization, project, environment and service. The target must carry every id up to its scope.
- Default deny: a missing rule, a missing id or a missing role returns `Forbidden` with cause and fix (`authorizeProcedure`).
- `apps/api/src/rpc/handlers.ts` calls `authorizeProcedure` (line 154). `apps/api/src/observability/tenant.ts` does the same for `logs.query`.

## avoid

- Do not add a panel procedure without a `PROCEDURE_RULES` entry.
- Do not pass a target without its ancestor ids; resolve organization, project, environment and service first.
- Do not grant access in a new code path that skips `authorizeProcedure`; ADR-036 keeps the decision here.
