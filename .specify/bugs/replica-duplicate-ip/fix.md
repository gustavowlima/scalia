# Bug Fix: a replica starts on an address another running replica holds

- **Slug**: replica-duplicate-ip
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

`checkReplicaStart` reads the unit's `IP=` and refuses when a running replica's installed unit holds the same address, naming it.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/agent/src/exec/replica-ops.ts` | modified | `addressFree`, before the signature check |
| `apps/agent/test/replica-ops.test.ts` | added test; scenario field | `otherUnits` installs other replica units |

## Local Verification

- The new test failed before the fix (the start went through), passes after; the other 42 replica tests pass.
