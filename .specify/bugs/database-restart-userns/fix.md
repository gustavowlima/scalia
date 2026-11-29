# Bug Fix: a managed database cannot start again after its uid range is taken

- **Slug**: database-restart-userns
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

The data volume is mounted with `:idmap`, so a start under any uid range owns the data.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/agent/src/exec/postgres.ts` | modified | `Volume=<unit>:/var/lib/postgresql:idmap` |
| `apps/agent/test/postgres.test.ts` | added test | the unit carries `:idmap` (failed before the fix) |
| `apps/agent/test/vm-database.test.ts` | updated | stop, a squatter takes the range, start, the table is still there |

## Local Verification

- `bun test test/postgres.test.ts`: the new test failed before the fix and passes after.
- VM `scalia-spike`: `vm-database.test.ts` passes with the restart step.

## Deviations from Assessment

None.

## Follow-ups

- None.
