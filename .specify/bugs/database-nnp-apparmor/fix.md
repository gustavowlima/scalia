# Bug Fix: managed Postgres never starts on an AppArmor host (NoNewPrivileges)

- **Slug**: database-nnp-apparmor
- **Fixed**: 2026-11-30
- **Assessment**: ./assessment.md
- **Decisions**: ./decisions.md
- **Status**: applied

## Changes
| File | Change | Notes |
|------|--------|-------|
| `apps/agent/src/exec/postgres.ts` | modified | the database unit no longer sets `NoNewPrivileges=true`, with the reason in a comment |
| `apps/agent/test/postgres.test.ts` | added test, updated list | asserts the unit has no `NoNewPrivileges`; the hardening list drops it (approved, decisions.md) |

## Local Verification
- Before: "the database unit does not set NoNewPrivileges, which hangs Postgres under AppArmor" failed. After: apps/agent 406 pass
  (two runs), typecheck and biome clean.
- On the test VM: see the T089 PITR run in specs/001-foundation-mvp/gate-report.md.
