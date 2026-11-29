# Bug Fix: a replica refused before it loaded keeps its Quadlet file

- **Slug**: refused-start-leaves-unit
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

`checkReplicaStop` answers `running` or `installed`; for an installed replica that never ran, `replica.stop` only removes its
Quadlet file. Neither: refused as before.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/agent/src/exec/replica-ops.ts` | modified | `checkReplicaStop` returns what it found |
| `apps/agent/src/exec/agent-exec.ts` | modified | plan without `systemctl stop` for an installed-only replica |
| `apps/agent/test/replica-ops.test.ts` | added test | file removed, no stop run |

## Local Verification

- The new test failed before the fix, passes after; the existing refusal test (no file) still passes.
- The leftover file on scalia-w3 was removed by hand.
