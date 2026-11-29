# Bug Fix: a decommissioned VM can reconnect after a panel restart

- **Slug**: decommission-revocation-memory
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

/agent/sync refuses a VM whose persisted state is decommissioned with 403, before any upgrade.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/api/src/agent/route.ts` | modified | reads the VM from the store; decommissioned gets 403 |
| `apps/api/test/agent-sync.test.ts` | added test | fresh hub, decommissioned VM: 403 (was 400, the upgrade attempt) |

## Local Verification

- `bun test` in apps/api: 603 pass, 0 fail; the new test failed before the fix.

## Deviations from Assessment

None.

## Follow-ups

- None.
