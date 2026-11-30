# Decisions: database-nnp-apparmor

- 2026-11-30, developer: fix by removing `NoNewPrivileges=true` from the database unit only (option "Tirar NoNewPrivileges").
  Approved change of expectation: `apps/agent/test/postgres.test.ts` "unit runs under crun with the trusted hardening flags"
  no longer lists `NoNewPrivileges=true`; a new assertion checks the unit does not carry it. Rejected: AppArmor unconfined.
