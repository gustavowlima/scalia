# Bug Fix: a release's replicas land on one worker

- **Slug**: placement-stacks-replicas
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

The scheduler spreads by the count of the service's replicas per VM, and a loaded replica holds its class's size.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/api/src/scheduler/schedule.ts` | modified | spread key is a count per VM, fewest first |
| `apps/api/src/deploy/replica-start.ts` | modified | `slotsOf` sizes loaded replicas with `sizingOf` (`heldBy`); `sizingOf` takes the four fields it reads |
| `apps/api/src/deploy/replica-rows.ts` | modified | `loaded` selects the service's resource class |
| `apps/api/test/scheduler.test.ts` | added test | usedVmIds [a, b, a] places on b (failed before: a) |
| `apps/api/test/replica-slots.test.ts` | added test | a small replica takes 512 MB / 500 mCPU (failed before: 0) |

## Local Verification

- `bun test test/scheduler.test.ts test/replica-slots.test.ts` → 7 pass; both new tests failed before the fix.
- Full API suite against scalia_test on scalia-ctl.
- OrbStack: the next deploy spreads the new release over w1 and w2.

## Deviations from Assessment

None.
