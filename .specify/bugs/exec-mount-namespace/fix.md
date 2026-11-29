# Bug Fix: db.create fails at readiness: agent-exec cannot exec into new containers

- **Slug**: exec-mount-namespace
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Changes

| File | Change | Notes |
|------|--------|-------|
| `images/bootc/app/config/systemd/scalia-agent-exec.service` | modified | no PrivateTmp / ProtectHome; comment names the rule |
| `apps/agent/test/exec-unit.test.ts` | added test | no mount-namespace option in the unit (failed before: PrivateTmp, ProtectHome) |

## Local Verification

- The test failed before the change and passes after.
- OrbStack: the same edit on w1, w2 and edge, agent-exec restarted; `db create` → the database reached `ready`.

## Deviations from Assessment

None.

## Follow-ups

- `database.delete` removes only the row: the instance keeps running and its address is reused by the next database
  (docs/debt.md, a feature: what happens to the data).
