# Bug Assessment: the CLI's default Postgres version is refused by the panel

- **Slug**: postgres-version-default
- **Created**: 2026-11-29
- **Source**: pasted text (found while wiring database provisioning, T067)
- **Verdict**: valid
- **Severity**: high

## Report (verbatim or summarized)

`scalia db create --env <project>/<environment>` without `--version` sends version "18" (apps/cli/src/commands/data.ts default). The panel accepts only 16 and 17 (`POSTGRES_VERSIONS` in apps/api/src/databases/create.ts), so the default command is refused with "Postgres 18 is not supported".

## Symptom

The documented default for creating a database fails. The only Postgres the platform runs is 18: the Scalia image (images/postgres, PostgreSQL 18.7), the restore plan (apps/agent/src/exec/pitr-plan.ts, `/usr/lib/postgresql/18/bin`) and the database unit (PGDATA under `/var/lib/postgresql/18/docker`). A database recorded as 16 or 17 would be provisioned as an 18 instance.

## Reproduction

1. `createManagedDatabase({ environment: preview, version: 18, sizeClass: "nano", storageConnection: null })`.
2. Observe `{ ok: false, cause: "Postgres 18 is not supported" }`.

## Suspected Code Paths

- `apps/api/src/databases/create.ts:7`: `POSTGRES_VERSIONS = [16, 17]`, a proposal written before the image was built.

## Root Cause Hypothesis

The list of versions was proposed before T065 built the image on PostgreSQL 18 and was never updated. Confidence: high.

## Proposed Remediation

**Preferred**: `POSTGRES_VERSIONS = [18]`, the one version the image, the unit and the restore plan run. Versions 16 and 17 are refused, since nothing can run them.

**Files likely to change**:
- `apps/api/src/databases/create.ts`
- `apps/api/test/databases.test.ts` and the fixtures that create databases with "16" or "17"

**Tests to add or update**:
- version 18 is accepted; 16 and 17 are refused.

## Risks & Considerations

- Existing rows with version 16 or 17 stay as recorded; none was provisioned (provisioning landed in the same change set).

## Open Questions

- None.
