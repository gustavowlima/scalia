# Bug Fix: a drain moves replicas to edge or control VMs

- **Slug**: drain-non-worker-target
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

`planDrain` targets only worker VMs outside the drain set.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/api/src/vms/drain.ts` | modified | worker role filter on targets |
| `apps/api/test/drain.test.ts` | added test | edge and control VMs are never targets (failed before: vm-edge, vm-control) |

## Local Verification

- `bun test test/drain.test.ts` → 5 pass; the new test failed before the fix.
- Full API suite against scalia_test: 726 pass.
- OrbStack: drain again; the replica lands on the other worker.

## Deviations from Assessment

None.
