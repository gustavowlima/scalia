# Bug Fix: two VMs on one kernel cannot both open their state volume

- **Slug**: state-mapper-shared-kernel
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

The state volume's mapper is named `scalia-state-<machine id>` (agent: /etc/machine-id; unit: `%m`); without a machine id the
plain name stays.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/agent/src/exec/luks.ts` | modified | stateMapper/stateMapperOf replace STATE_MAPPER |
| `apps/agent/src/exec/seal.ts`, `state-disk.ts` | modified | read the same name |
| `images/bootc/app/config/systemd/scalia-state-luks.service` | modified | open, mount, close and status use scalia-state-%m |
| `apps/agent/test/seal-luks.test.ts` | added test | failed before the fix |
| `apps/agent/test/seal-unit.test.ts` | updated | expands %m as systemd does; expected names follow |

## Local Verification

- `bun test` in apps/agent: 384 pass. Then the OrbStack machines (one kernel) each open their own volume (e2e run).

## Deviations from Assessment

None.

## Follow-ups

- None.
