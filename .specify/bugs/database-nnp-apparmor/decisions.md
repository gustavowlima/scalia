# Decisions: database-nnp-apparmor

- 2026-11-30, developer: approved dropping `NoNewPrivileges=true` from the database unit only, and the matching test expectation change in `apps/agent/test/postgres.test.ts`. Rejected: AppArmor unconfined.
