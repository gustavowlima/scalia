# Bug Fix: the agent's own Quadlet services are listed as replicas

- **Slug**: agent-units-listed-as-replicas
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

`listReplicas` keeps only units whose `Description=` starts with `REPLICA_DESCRIPTION`. `message()` also keeps the cause of a
failure that is not an `Error` (the metrics push logged `[object Object]`).

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/agent/src/exec/replicas.ts` | modified | `isReplicaUnit` |
| `apps/agent/test/executor.test.ts` | added test; fixture | the unit fixture now carries the replica description (expected results unchanged) |
| `apps/agent/src/reconcile/types.ts` | modified | `message()` reads `message` or JSON of a plain object |
| `apps/agent/test/error-message.test.ts` | added test | |

## Local Verification

- The new listing test failed before the fix, passes after; the old ones pass with the real-shaped fixture.
- scalia-w3: 0 metrics push errors after the upgrade (19 per minute before).

## Deviations from Assessment

The fixture change was planned in the assessment; no assertion changed.
