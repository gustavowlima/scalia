# Bug Fix: a rollback after a partial traffic shift leaves an edge on the stopped replicas

- **Slug**: rollback-keeps-new-route
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

`rollbackProgram` reloads the edges of an exposed service after stopping the new replicas; the routes are the live release's.
An edge that refuses is logged and the rollback stands.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/api/src/deploy/replica-start.ts` | modified | `routeServiceTraffic` at the end of the rollback, refusals logged |
| `apps/api/test/deploy-replicas.test.ts` | added test; fixture | `driverFor` takes an edge world |

## Local Verification

- The new test failed before the fix (no `caddy.reload`), passes after, on the test database (scalia-ctl).
- The suite has a timing-sensitive test (`awaitHealth probes each replica`, 5 s) that failed under host load in one run and
  passes alone, with and without this change.
