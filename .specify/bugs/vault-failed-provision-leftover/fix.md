# Bug Fix: a failed vault provisioning leaves the volume

- **Slug**: vault-failed-provision-leftover
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

`provisionStateVolume` removes the volume file and the key it wrote when formatting fails (after the loop device is released),
so the next retry starts clean.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/agent/src/exec/luks.ts` | modified | `formatWith(...).pipe(Effect.onError(remove volume + key))` |
| `apps/agent/test/seal-luks.test.ts` | added test | mkfs fails: volume and key removed, after the detach |

## Local Verification

- `bun test test/seal-luks.test.ts`: the new test failed before the fix (volume not removed), passes after.
- scalia-w3: the mkfs race happened again on a fresh install; the retry provisioned the vault and the VM registered.
