# Bug Fix: the state volume stays closed after the first provisioning

- **Slug**: vault-volume-closed-after-provision
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

After the record is written, `provisionStateVolume` starts `scalia-state-luks.service`, the one opener, so the first seal lands
in the volume on a fresh host.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/agent/src/exec/luks.ts` | modified | `systemctl start scalia-state-luks.service` after `recordVault` |
| `apps/agent/test/seal-luks.test.ts` | added test | the start runs after the record write |

## Local Verification

- The new test failed before the fix, passes after; the seal and first-boot suites pass.
- scalia-w3 (Ubuntu 24.04) and scalia-w4 (Debian 13): vault provisioned, volume open, registration with no manual step.

## Deviations from Assessment

None. Answering an existing record still runs no command (existing test kept).
