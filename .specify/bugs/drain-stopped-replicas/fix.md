# Bug Fix: a drain is refused on any VM that ever ran a stopped replica

- **Slug**: drain-stopped-replicas
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

Production drains read the replicas that hold work (placed or running), each with its release's digest and number.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/api/src/deploy/replica-rows.ts` | modified | `loaded` selects the release's image digest and number |
| `apps/api/src/deploy/replica-move.ts` | modified | `drainableReplicas` |
| `apps/api/src/agent/fleet.ts` | modified | optional `replicas` port on `storeFleet` and `storeVmFleet` |
| `apps/api/src/server.ts`, `apps/api/src/index.ts` | modified | `drainReplicas` passed like `replicaMove` |
| `apps/api/test/deploy-replicas.test.ts` | added test | "a drain moves only the running replicas of the VM, each with its release" |
| `apps/api/test/replica-slots.test.ts` | fixture | the two new LoadedReplica fields |

## Local Verification

- The new test failed before the fix with VmHostFailed at vms/actions.ts:116 ("has no release recorded"). After the fix it
  failed on the target VM, which exposed drain-cross-org-target; with both fixes it passes. Full suite: 725 pass.

## Deviations from Assessment

- The test's fleet gained the production replica source (`replicas: drainableReplicas`) with the fix; its assertions did
  not change.
