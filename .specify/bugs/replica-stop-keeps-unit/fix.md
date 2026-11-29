# Bug Fix: a stopped replica starts again at the next reboot

- **Slug**: replica-stop-keeps-unit
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

replica.stop removes the replica's Quadlet file once its unit stopped.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/agent/src/exec/agent-exec.ts` | modified | replica.stop plan gets `removes: [<QUADLET_DIR>/<id>.container]`; the removal refusal's fix names the operation |
| `apps/agent/test/replica-ops.test.ts` | added test | the file is removed (failed before: not removed) |

## Local Verification

- `bun test` in apps/agent → 388 pass; the new test failed before the fix.
- OrbStack: the stale files of stopped replicas removed by hand, the new agent installed, then a deploy and a worker
  reboot (panel off) with only the live replicas starting.

## Deviations from Assessment

None.
