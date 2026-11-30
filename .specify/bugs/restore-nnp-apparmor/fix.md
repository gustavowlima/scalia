# Bug Fix: PITR restore containers hang on an AppArmor host (no-new-privileges)

- **Slug**: restore-nnp-apparmor
- **Fixed**: 2026-11-30
- **Assessment**: ./assessment.md
- **Decisions**: ./decisions.md
- **Status**: applied

## Changes
| File | Change | Notes |
|------|--------|-------|
| `apps/agent/src/exec/database-restore.ts` | modified | `containerFlags` no longer passes `--security-opt=no-new-privileges`; the comment names both bugs |
| `apps/agent/test/database-restore.test.ts` | added test | the three restore containers keep `--runtime=crun`, `--userns=auto`, `--cap-drop=ALL` and carry no `no-new-privileges` |

## Local Verification
- Before: the new test failed, showing the flag on the volume-preparation container. After: apps/agent 406 pass, 0 fail; typecheck and biome clean.
- On the AppArmor test VM (`scalia-test-vm-neb`, Ubuntu 24.04): see the T089 PITR run in specs/001-foundation-mvp/gate-report.md.
