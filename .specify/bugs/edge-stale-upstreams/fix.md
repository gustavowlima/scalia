# Bug Fix: the edge routes to replicas of old releases

- **Slug**: edge-stale-upstreams
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

`hostTargetsOf` now routes only running replicas of the serving release: the deploying release once one of its replicas
runs (the traffic shift), else the live release. Stopped replicas and failed or superseded releases are never routed.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/api/src/domains/pg-edge-store.ts` | modified | status filters on the replica/release join; per-service choice of the serving release |
| `apps/api/test/pg-edge-store.test.ts` | added test | live, superseded, failed and deploying releases with running, stopped and placed replicas |
| `docs/debt.md` | added row | a rollback after a partial shift does not reload the edges |

## Tests Added or Updated

- `pg-edge-store.test.ts` "a host routes only the running replicas of the deploying release, else of the live release":
  failed before the fix (received the stopped 10.96.0.2, 10.96.0.3, 10.96.0.5 and the placed 10.96.0.6), passes after.

## Local Verification

- `bun test test/pg-edge-store.test.ts test/deploy-replicas.test.ts test/pg-vm-writes.test.ts` against scalia_test → 24 pass.
- OrbStack: after redeploying the panel, a deploy under a 0.5 s client poll; the edge config names only the live replicas.

## Deviations from Assessment

None.

## Follow-ups

- The rollback re-route (docs/debt.md).
