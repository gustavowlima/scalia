# Bug Fix: the CLI's default Postgres version is refused by the panel

- **Slug**: postgres-version-default
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

`POSTGRES_VERSIONS` is now `[18]`, the version the Scalia image, the database unit and the restore plan run, so `scalia db create`
with its default version is accepted, and versions no image runs are refused.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/api/src/databases/create.ts` | modified | `POSTGRES_VERSIONS = [18]` |
| `apps/api/test/databases.test.ts` | added test | 18 accepted, 16 and 17 refused |
| `apps/api/test/*.test.ts` (8 files) | modified fixtures | database fixtures use version "18" |

## Tests Added or Updated

- `apps/api/test/databases.test.ts` "Postgres 18, the image's version and the CLI default, is accepted; 16 and 17 are refused": failed
  before the fix (18 refused), passes after.

## Local Verification

- `bun test` in apps/api: 601 pass, 0 fail.

## Deviations from Assessment

None.

## Follow-ups

- None.
