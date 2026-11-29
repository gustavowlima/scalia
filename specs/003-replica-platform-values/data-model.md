# Data Model: Valores de plataforma das réplicas

Source: [spec.md](./spec.md) (FR-001 to FR-011) and [plan.md](./plan.md) (Decisions 3 and 4).

## Changed entities

### release (table `release`, `apps/api/src/db/schema.ts`)

| Field | Column | Type | Null | Default | Rule |
|---|---|---|---|---|---|
| imageRepository | `image_repository` | text | yes | none | FR-001: required by `deploy.start` for new releases; no tag, no digest in the value. Existing rows stay null and are refused by name at deploy. |

The existing `image_digest` column is unchanged.

### service (table `service`, `apps/api/src/db/schema.ts`)

| Field | Column | Type | Null | Default | Rule |
|---|---|---|---|---|---|
| command | `command` | jsonb (array of text) | yes | none | FR-002: at least one argument, no empty argument, at most 64 arguments and 4096 characters in total. |
| runUser | `run_user` | integer | yes | none | FR-004: 1 to 2147483647; 0 refused. |
| pidsLimit | `pids_limit` | integer | yes | none | FR-005: 256 to 4096. |

The network is not stored (FR-003): it is derived from the (project, environment) pair of the service on the VM where the replica is placed.

## Migration

- Name: `<timestamp>_replica_platform_values` in `apps/api/src/db/migrations/`.
- `migration.sql`: `ALTER TABLE release ADD COLUMN image_repository text;` and `ALTER TABLE service ADD COLUMN command jsonb, ADD COLUMN run_user integer, ADD COLUMN pids_limit integer;`. No default, no backfill, no `NOT NULL`: existing rows stay valid and refused by name until set.
- `down.sql` (hand-written, in one transaction): drops the four columns. Reversible because no other table reads them.
- Data risk: none on existing rows. A rollback loses any values recorded after the migration; the audit chain keeps the history (FR-009).

## Validation (where)

- Request schemas in `packages/contracts/src/panel.ts` decode the shapes (types, ranges).
- Business rules (FR-002 content limits, FR-004 zero refused, FR-005 range) are checked by the procedure that writes the value, before the write, and the cause names the field.
- The reader in `apps/api/src/deploy/platform-values.ts` checks completeness at deploy (FR-006) and returns the missing list; it never fills a value (FR-008).

## Personal data

None. The values describe the application and the platform. The audit event records the actor id, already covered by the organization's audit trail.

## State

No state machine is added. The release status flow (`pending` → `deploying` → `live`/`failed`) is unchanged; a refusal at deploy follows the existing rule for a release that cannot start (the release is marked failed with the cause, as other refusals already are).
