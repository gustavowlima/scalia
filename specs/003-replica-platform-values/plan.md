# Implementation Plan: Valores de plataforma das réplicas

**Branch**: `feat/foundation-mvp` (current; no branch created for this feature) | **Date**: 2026-11-28 | **Spec**: [spec.md](./spec.md) (Status: Approved)

**Input**: Feature specification from `/specs/003-replica-platform-values/spec.md`

## Summary

Replicas are refused today because the panel records none of the values a unit needs. This plan records them: the image repository per release, and the command, run user and pids limit per service. The replica's network is not recorded: it is the (project, environment) pair on the VM where the replica is placed. Deploy builds the unit from the recorded values through `UnitPlatform` and `renderReplicaUnit`; a missing value is refused by name before any unit reaches a VM. Existing services and releases stay refused until the values are set. The approach follows the spec's Decisions section.

## Technical Context

**Language/Version**: TypeScript on Bun 1.4.4 (`images/bootc/app/Containerfile`, `BUN_IMAGE`); `bun.lock` at the repo root.

**Primary Dependencies**: Effect 4.1.7 (pinned in `package.json`; v4 APIs only, see `AGENTS.md` "Effect"); Drizzle ORM 1.0.0-rc.6 with hand-written `down.sql` per migration (`apps/api/src/db/migrations`); Zod 4.6.7 for shared schemas; `@scalia/contracts` for wire types.

**Storage**: PostgreSQL 18 through Drizzle (`apps/api/src/db/schema.ts`); the in-memory and Postgres stores behind `PanelStore` (`apps/api/src/rpc/store.ts`, `apps/api/src/rpc/pg-store.ts`).

**Testing**: `bun test` per package; contract tests in `packages/contracts/test`; API tests under `apps/api/test`; a destructive database test runs only against `*_test` (`postgresql://scalia@127.0.0.1:55432/scalia_test`).

**Target Platform**: Linux (the panel server, and the VM agent under gVisor on the app image).

**Project Type**: web service (panel API) with a VM agent; the spec covers the API and the wire contract only.

**Performance Goals**: none new; a deploy's refusal path must not add a remote call (the values are read from the same store read the deploy already does).

**Constraints**: files under 1000 lines (`AGENTS.md` "Code quality"); no `../` imports, `@/` alias inside a package, `@scalia/...` between packages, no file extensions; `Predicate` module for runtime checks; Effect at the boundary, one `onHost` per module; wire shape defined once in `packages/contracts`.

**Scale/Scope**: a few fields on two tables; three RPC procedures touched (`service.create`, `service.update`, `deploy.start`); one refusal path in `replica-start.ts`.

## Constitution Check

*GATE: evaluated once, before design. Re-checked after design: no change.*

The project constitution (`.specify/memory/constitution.md`) is still the unfilled template (`[PROJECT_NAME]`, `[SECTION_2_NAME]`), so it has no principles to check against. The governing rules are `AGENTS.md`. Gates:

| Rule (AGENTS.md) | Status | Note |
|---|---|---|
| Files under 1000 lines | **Violated before this change**: `apps/api/src/rpc/handlers.ts` (1700), `apps/api/src/rpc/pg-store.ts` (1122) | An existing oversized file is debt and is not grown. New handlers and store methods go in new modules (see Modules). Debt rows to add to `docs/debt.md`. |
| Rules live in the model | Pass | The rule "which values a replica needs" lives in the unit type (`UnitPlatform`) and in the new platform reader, not as `if` exceptions in the handler. |
| One wire contract | Pass | New fields are defined once in `packages/contracts/src/panel.ts`. |
| Effect at the boundary, once | Pass | The new reader is an Effect program; no Promise wrapper per call. |
| Reuse canonical helpers | Pass | Refusals use the existing `Conflict`/`required` helpers and the `cause`/`fix` shape. |
| Timing is a value | Not applicable | No retries or delays. |

**Gate result**: pass, with one debt item (the two oversized files pre-date this plan).

## Decisions

Each real unknown, and how it was settled. No external research was needed: the stack is pinned and the questions were answered by the repository.

1. **Network name of a pair**: the replica unit needs a bridge name (`scalia-` + 8 hex, `packages/contracts/src/agent-operations.ts`, `BridgeName`). The API does not create it today (`bridge.apply` is not sent by `apps/api`; T050 is open). Decision: derive it with one pure function `pairBridgeName(envId)` in `packages/contracts` = `scalia-` + the first 8 hex characters of SHA-256 of the environment id. The same function is used by the replica path and by the future `bridge.apply` sender, so they agree. Risk: two environments on one VM with the same 8 hex prefix. The placer refuses that VM for the second pair (named cause) instead of sharing a bridge.
2. **Missing bridge at start**: if the bridge does not exist on the VM, the agent refuses the replica start. This is a known gap until T050 sends `bridge.apply`. It is recorded as a dependency, not solved here (see Out of Scope in the spec and the risk note below).
3. **Release repository column**: nullable `image_repository text`. Existing rows stay null. Reason: a non-null column without a default would fail the migration on existing data; null is refused at deploy by name (FR-006), which is the spec's behavior.
4. **Service columns**: nullable `command jsonb` (array of strings), `run_user integer`, `pids_limit integer`. Reason: same as 3; null is refused by name.
5. **`service.update`**: implemented in a new module for the three service values only (spec Decision 3). The other update fields keep `NotImplemented`.
6. **Refusal shape**: the existing `Conflict` with `cause` naming every missing field, and a `fix` that says what to record. `unrecordedPlatform` is replaced by a reader that returns the missing list.
7. **Audit**: one audit event per changed value, written by the same procedure that changes it (FR-009), using the existing audit chain (`apps/api/src/audit`). Action names added to `apps/api/src/audit/actions.ts`.
8. **Read/write roles**: reuse `authorizeCall` with the existing `service.create` / `deploy.start` permissions; add `service.update` and `release.repository` rules to the policy table in `apps/api/src/authz/policy.ts` (FR-010).

## Interfaces

| Kind | Name / route | Frame or contract | Auth (who may use it) | FRs |
|---|---|---|---|---|
| RPC | `deploy.start` | `DeployStartRequest` gains `repository` (`packages/contracts/src/panel.ts`) | `deploy.start` on the service (existing) | FR-001 |
| RPC | `service.create` | `ServiceCreateRequest` gains optional `command`, `runUser`, `pidsLimit` | `service.create` on the environment (existing) | FR-002, FR-004, FR-005 |
| RPC | `service.update` | `ServiceUpdateRequest` gains optional `command`, `runUser`, `pidsLimit`; other fields keep `NotImplemented` | writer on the service (new rule, FR-010) | FR-002, FR-004, FR-005, FR-010 |
| RPC | `service.get` / `service.list` | response unchanged for existing fields; the three values are returned to readers | reader on the service | FR-010 |
| Event | audit `platform.value.set` | one event per changed value: actor, target, field, previous value | per-org audit chain | FR-009 |
| Behavior | replica start (`deploy.start` path) | refusal names missing values before any unit is sent; unit built from values | operator | FR-003, FR-006, FR-007, FR-008, FR-011 |

The wire contract is the TypeScript schemas in `packages/contracts/src/panel.ts`; `contracts/platform-values.md` is the field reference.

## Modules

| Module | Reuse / new | Path | Notes (method used, or why nothing existing fits) |
|---|---|---|---|
| Platform values reader (missing list, pure) | new | `apps/api/src/deploy/platform-values.ts` | `replica-start.ts` is 384 lines; the reader is a pure function over service and release records, so it does not grow the handler. |
| `service.update` handler | new | `apps/api/src/rpc/service-update.ts` | `handlers.ts` is 1700 lines and is not grown; the procedure is wired into the handler map by one line. |
| Store methods for the new columns | new | `apps/api/src/rpc/pg-platform-store.ts` | `pg-store.ts` is 1122 lines; new methods compose into the store object. |
| Schema columns and migration | reuse + new migration | `apps/api/src/db/schema.ts` (626 lines) and `apps/api/src/db/migrations/<timestamp>_replica_platform_values/` | Same pattern as `20261128061500_replica_text_id`: `migration.sql` plus `down.sql`. |
| Wire fields | reuse | `packages/contracts/src/panel.ts` (955 lines, under the limit; adds fields only) | Existing request schemas extended. |
| Pair bridge name | new (pure) | `packages/contracts/src/pair-bridge.ts` | One function, used by the replica path and the future `bridge.apply` sender (Decision 1). |
| Audit actions | reuse | `apps/api/src/audit/actions.ts` | Add `platform.value.set`. |
| Authz rules | reuse | `apps/api/src/authz/policy.ts` | Add the `service.update` rule. |
| Refusal helpers | reuse | `apps/api/src/deploy/replica-start.ts` (`Conflict`, cause/fix) | Existing shape; no new error type. |

## Project Structure

### Documentation (this feature)

```text
specs/003-replica-platform-values/
├── spec.md              # approved spec, with Decisions
├── plan.md              # this file
├── data-model.md        # persisted fields and migration
├── contracts/
│   └── platform-values.md   # field reference for the wire contract
├── checklists/
│   └── requirements.md
└── tasks.md             # NOT created yet: next step after approval of this plan
```

No `research.md` and no `quickstart.md`: the acceptance tests per requirement replace it (`test-plan` is the tasks' verify step).

### Source Code (repository root)

```text
apps/api/src/
├── db/
│   ├── schema.ts                         # +3 columns on service, +1 on release
│   └── migrations/<ts>_replica_platform_values/{migration.sql,down.sql}
├── deploy/
│   ├── platform-values.ts                # new: pure reader of missing values
│   └── replica-start.ts                  # unrecordedPlatform replaced by the reader
├── rpc/
│   ├── service-update.ts                 # new: service.update for the three values
│   ├── pg-platform-store.ts              # new: store methods for the new columns
│   └── handlers.ts                       # +1 line per procedure wiring (no growth beyond wiring)
├── audit/actions.ts                      # +platform.value.set
└── authz/policy.ts                       # +service.update rule

packages/contracts/src/
├── panel.ts                              # +fields on DeployStartRequest, ServiceCreateRequest, ServiceUpdateRequest
└── pair-bridge.ts                        # new: pairBridgeName(envId)

apps/api/test/
├── platform-values.test.ts               # FR-006, FR-008 (pure reader)
├── service-update.test.ts                # FR-002, FR-004, FR-005, FR-010, FR-009
└── replica-start-platform.test.ts        # FR-007, FR-011 (unit built from values)
packages/contracts/test/
└── pair-bridge.test.ts                   # Decision 1 (name shape, determinism)
```

**Structure Decision**: extend the existing API modules; new code goes in new files so no oversized file grows. No new package.

## Risks and dependencies (read before approval)

- **Bridge not created by the API (T050).** After this feature, a replica can be refused by the agent if the pair's bridge does not exist on the VM. The spec's US1 scenario "the app responds" depends on T050 too. Not solved here; the start path reports it by name.
- **Old releases stay refused.** A release created before this change has no repository and cannot be given one (no `release.update`). Redeploying the same image means a new release. This is the spec's behavior (US2), stated plainly.
- **Live replicas.** FR-011: values apply to new replicas only; running replicas are not touched.

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|---|---|---|
| Two existing files over 1000 lines are not split by this feature | Splitting `handlers.ts` and `pg-store.ts` is a refactor with no behavior change, which needs its own plan (`AGENTS.md`: refactor → plan, approval) | Splitting them here would mix a refactor into a feature and enlarge the review |
