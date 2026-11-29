# Bug Fix: a request that fails in the panel is answered 500 and logged nowhere

- **Slug**: silent-http-500
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

`logFailedRequests`, a server middleware, logs every failed request with its cause (`Effect.logError`, interrupts excepted);
successful requests stay unlogged, as before.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/api/src/server.ts` | modified | `logFailedRequests`, passed to `HttpRouter.serve` |
| `apps/api/test/failed-request-log.test.ts` | added test | a dying request is logged with its cause; a successful one is not |

## Local Verification

- The test failed before the fix (no export), passes after.
- e2e: the next failed registration logged `cannot execute INSERT in a read-only transaction`, which led to the router fix
  (its health checks were never enabled: `check` was missing, so connections went round-robin to the replica).
