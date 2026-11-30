# Decisions: restore-nnp-apparmor

- 2026-11-30, developer: approved the cause (the restore containers set no-new-privileges, which hangs `gosu` under AppArmor) and the failing test.
  Fix: remove `--security-opt=no-new-privileges` from `containerFlags` in `apps/agent/src/exec/database-restore.ts`, as was done for the unit
  (database-nnp-apparmor). Rejected, as before: AppArmor unconfined. Unifying the restore flags with the unit's list is left to `docs/debt.md`.
