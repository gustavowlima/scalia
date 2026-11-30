# Bug Fix: replicas of a previous registration keep running after the host registers again

- **Slug**: orphan-replicas-after-reenroll
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

The boot report names the replicas the host runs. On the report that finishes a registration (`registering` → `ready`), the panel
sends `replica.stop` (stop and remove the unit) for each one it has no record of on that VM, with a warning naming it and a line
for the outcome. A known replica is never stopped, and a report from a VM in any other state stops nothing (a move can have
relocated a row before its source copy stops).

## Changes

| File | Change | Notes |
|------|--------|-------|
| `packages/contracts/src/vm-operations.ts` | modified | `AgentBootReport.replicas`, optional, at most 500 ids (additive) |
| `apps/agent/src/net/boot-report.ts` | modified | reads `replicas.list` beside `host.probe`; an unreadable list leaves the field out |
| `apps/api/src/vms/state.ts` | modified | `unknownReplicasAtRegistration`, pure, next to `bootReportState` |
| `apps/api/src/agent/boot-report.ts` | modified | logs and sends `replica.stop` for each unknown replica, in the background |
| `apps/api/test/boot-report.test.ts` | added tests | registering report stops only the unknown ones; a ready VM's report stops none |
| `apps/agent/test/boot-report-send.test.ts` | added test | the report carries the replica ids |

## Local Verification

- The registering test failed before the fix (no event published, `[]`), passes after.
- `bun test` in apps/api (DB-backed tests skipped: no `SCALIA_DB_URL`) and apps/agent pass; `tsc --noEmit` clean in apps/api,
  apps/agent, packages/contracts; `biome check` clean on the changed files.

## Rollout

The panel and the agent both need the new build. A VM already `ready` is not cleaned by this fix: its orphans are stopped when it
registers again (new token), or by hand.
