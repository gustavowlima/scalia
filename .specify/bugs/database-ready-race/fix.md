# Bug Fix: db.create can create the stanza against the entrypoint's temporary server

- **Slug**: database-ready-race
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

db.create asks readiness over TCP, which the temporary init server does not answer.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/agent/src/exec/database.ts` | modified | `pg_isready -h 127.0.0.1 -U postgres` |
| `apps/agent/test/database.test.ts` | added test, updated expectation | readiness over TCP; the step list shows the new argv |

## Local Verification

- `bun test test/database.test.ts`: the new test failed before the fix and passes after. VM run passes.

## Deviations from Assessment

None.

## Follow-ups

- None.
