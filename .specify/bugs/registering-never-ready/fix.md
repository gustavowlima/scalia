# Bug Fix: a registered VM never becomes ready

- **Slug**: registering-never-ready
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

A registering VM's boot report makes it ready on a match or an unknown digest result.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/api/src/vms/state.ts` | modified | registering -> ready in deriveVmState |
| `apps/api/test/vms-state.test.ts` | added test | failed before the fix |

## Local Verification

- `bun test` in apps/api: 613 pass. On OrbStack the three registered VMs move to ready on their next boot report.

## Deviations from Assessment

None.

## Follow-ups

- None.
