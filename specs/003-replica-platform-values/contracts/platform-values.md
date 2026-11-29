# Contract: platform values of a service and a release

The executable contract is the TypeScript schemas in `packages/contracts/src/panel.ts`. This file is the field reference. Both sides import those schemas; nothing is copied.

## Requests

### `deploy.start` (`DeployStartRequest`)

| Field | Type | Required | Rule | FR |
|---|---|---|---|---|
| serviceId | string | yes | existing | — |
| imageDigest | ImageDigestField | yes | existing | — |
| **repository** | string | **yes (new)** | image repository without tag or digest; `Schema.isPattern` on the path grammar | FR-001 |
| idempotencyKey | IdempotencyKey | yes | existing | — |

Refusal names the field: `release has no repository` → fix: `Send the image repository with the release`.

### `service.create` (`ServiceCreateRequest`)

| Field | Type | Required | Rule | FR |
|---|---|---|---|---|
| **command** | Array of string | optional (new) | 1 to 64 arguments, none empty, 4096 characters in total | FR-002 |
| **runUser** | Int | optional (new) | 1 to 2147483647 | FR-004 |
| **pidsLimit** | Int | optional (new) | 256 to 4096 | FR-005 |

Existing fields unchanged. Omitted values stay null; a service without them is refused at deploy (FR-006).

### `service.update` (`ServiceUpdateRequest`)

| Field | Type | Required | Rule | FR |
|---|---|---|---|---|
| serviceId | string | yes | existing | — |
| **command** | Array of string | optional (new) | as `service.create` | FR-002 |
| **runUser** | Int | optional (new) | as `service.create` | FR-004 |
| **pidsLimit** | Int | optional (new) | as `service.create` | FR-005 |
| port, replicas, exposed, healthCheck | existing | optional | still `NotImplemented` in this feature | — |

Only the three new fields are implemented here. A request that carries only the existing fields keeps the `NotImplemented` answer.

## Responses

### Service (`Service` / `ServiceCreated`)

The three values are returned to members who can read the service (FR-010): `command`, `runUser`, `pidsLimit`, each optional so a service without them still decodes.

### Release (`Release`)

`repository` is returned to readers of the release. Optional so that releases created before this change still decode.

## Errors

| Cause (named) | Fix (stated) | When |
|---|---|---|
| `service <id> has no recorded command, run user or pids limit` (names each) | `Record the command, run user and pids limit with service.update, then deploy again.` | deploy of a service with missing values (FR-006) |
| `release <id> has no recorded image repository` | `Deploy a new release with the image repository. This release cannot be started.` | deploy of an old release (US2) |
| `command has N arguments, the limit is 64` (and the other limits) | the limit stated | invalid value (FR-002, FR-004, FR-005) |
| `runUser 0 is root; use a non-root user id` | `Use a user id from 1 to 2147483647.` | FR-004 |

## Audit

Each changed value writes `platform.value.set` with the actor, the target (service or release), the field and the previous value (FR-009).
