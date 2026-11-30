# Tasks: Managed database backup reliability

**Input**: [spec.md](./spec.md) (Status: Approved), [plan.md](./plan.md), [data-model.md](./data-model.md), [contracts/rpc.md](./contracts/rpc.md), [test-plan.md](./test-plan.md)

**Tests**: included, and required. The developer's rule for this feature is that the CI covers every feature: each FR and SC has a test that runs in CI (test-plan.md), tagged in its title `@005-database-backup-reliability @FR-nnn` or `@SC-nnn`.

**Organization**: by user story. Setup and Foundational block all stories. US3 needs US2 (it drops WAL only with the alert and the facts in place, spec P3).

**Verify step for every task that writes code**: `bun test <file>` in its package, then `bun run typecheck` and `bunx biome ci .` at the repo root, before the task is marked done. A test written before its code must fail first, for the reason the task names.

**Constraints quoted from data-model.md and contracts/rpc.md** (apply to the tasks that write them):
- `last_backup_type`: "texto: `full`, `diff`, `incr`", nullable.
- `wal_lag_seconds` and `archive_failed_count`: "inteiro, 0 ou mais", nullable.
- `last_archived_at`, `facts_reported_at`, `wal_gap_from`, `wal_gap_to`: timestamptz, nullable, no default.
- migration: "reversível: o `down` remove as seis colunas".
- `DatabaseBackupFacts.archive.lagSeconds`: "inteiro, 0 ou mais"; `lastBackup.finishedAt`: "em UTC"; "um campo fora do contrato, um valor negativo ou um horário que não é UTC recusa o relatório inteiro".
- `agent.backupFacts`: "no máximo 100 por chamada".
- PITR refusal: "`wal_gap_from <= T` e (`wal_gap_to` é nulo ou `T < wal_gap_to`)".

**Rules from AGENTS.md** for every task: imports with `@/` inside a package and `@scalia/...` between packages, no extension; Effect 4 for side effects (`ChildProcessSpawner`, `FileSystem`, `Schedule` values); pure logic stays plain functions; the wire contract only in `packages/contracts`; a file stays under 1000 lines (`handlers.ts` and `pg-store.ts` are already over and do not grow beyond what a task names).

## Format: `[ID] [P?] [Story] Description`

- **[P]**: different file, no dependency on an incomplete task.
- **[Story]**: US1, US2, US3. Setup, Foundational and Polish have no story label.

---

## Phase 1: Setup

- [X] T001 Run the DB-backed suite locally: start a Postgres container with a database named `scalia_test`, run `bun test` in `apps/api` with `SCALIA_DB_URL` pointing at it, and write the counts (pass, fail, skip) and the name of every failing test to `specs/005-database-backup-reliability/baseline.txt`
- [X] T002 Fix every test T001 found red, without changing an assertion or skipping a test: the known cases are the malformed `apps/api/src/db/migrations/20261128061500_replica_text_id/snapshot.json` and "first administrator on an empty scratch database"; update `baseline.txt` to zero failures (result: no test needed a change; the cause was the missing `db:migrate` step, which T003 adds to CI)
- [X] T003 Add a Postgres service to the `ci` job in `.github/workflows/ci.yml`: image pinned by digest, `POSTGRES_DB=scalia_test`, a health check, and `SCALIA_DB_URL` in the job environment, so the `skipIf(!hasDb)` tests run in CI; validate the YAML and record in `docs/operations/ci.md` that the first GitHub run is still pending
- [X] T004 [P] Freeze the current renderer output as `apps/agent/test/fixtures/backup/pgbackrest-before.conf` (render with the existing `renderPgbackrestConfig` from a fixed `DbRepo`, before T013 changes it)
- [X] T005 Capture the real fixtures on the Magalu test VM (start it with `mgc virtual-machine instances start`, reach it through the jump host, build and run a managed database with the current build against the bucket): `apps/agent/test/fixtures/backup/pgbackrest-info.json` (one full, one differential, one incremental), `pg-stat-archiver.txt`, and `postgres-log-drop.txt` (set a tiny `archive-push-queue-max` in the database's `pgbackrest.conf`, stop the object store route, generate WAL until the drop warning appears, then copy the container log lines around it); remove every key, secret and address from the fixtures, and record the exact warning text in `plan.md` Decision D6

---

## Phase 2: Foundational (blocks all stories)

- [X] T006 [P] Add `DatabaseBackupFacts` and `AgentBackupFactsRpc` to `packages/contracts/src/agent.ts` exactly as `contracts/rpc.md` defines them, next to `AgentMetricsRpc`, with `Schema.isMaxLength(100)` on the array, UTC-only timestamps and non-negative integers; export them from the package index (added `lastFullBackupAt`: only a full backup closes a WAL gap, and the latest backup can be a later incremental)
- [X] T007 [P] Write `packages/contracts/test/backup-facts.test.ts` with the title tag `@005-database-backup-reliability @FR-009`: accepts a valid report; refuses a negative or fractional `lagSeconds`, a non-UTC time, an unknown backup type, a missing field and 101 entries, and drops an unknown field (the contracts are additive)
- [X] T008 Add the `db.backupFacts` operation (`{ op, instance }`, `instance` the same `InstanceId` as `db.create`) to `packages/contracts/src/agent-operations.ts` and to the `AgentOperation` union (superseded by T020: it ended up a query of `agent-exec.ts`, not an operation)
- [X] T009 Add the six columns of data-model.md to `managedDatabase` in `apps/api/src/db/schema.ts` and a new migration folder under `apps/api/src/db/migrations/` with its `up`, `down` and snapshot; extend the migration test so it goes up, down and up again and checks the six columns, using the pattern of the existing "newest migration goes down and back up" test
- [X] T010 Record the facts in the panel's rows: the pure rules in `apps/api/src/databases/backup-facts.ts` (`applyBackupFacts`: the last backup only moves forward, a drop opens or keeps the interval, only a full backup after it closes it) and `apps/api/src/databases/backup-facts-rows.ts` (`BackupFactsRows.record`, Postgres layer: one transaction with the row locked, `where id = $1 and vm_id = $2`, false for another VM, an unknown database or an id that is not a uuid), written test first in `apps/api/test/backup-facts-rules.test.ts` and `apps/api/test/backup-facts-db.test.ts`. Deviation from the plan: the store's `DatabaseRecord` carries no VM (the comment of `databases/database-rows.ts` says so), so this is a service of its own and `pg-store.ts` (already over 1000 lines) does not grow for the write
- [X] T011 Scaffold the CI integration: a job `pgbackrest-integration` in `.github/workflows/ci.yml` (ubuntu-latest, 30 minute limit, Bun, `bun install --frozen-lockfile`, Buildah build of `images/postgres`, SeaweedFS pinned by digest with a throwaway self-signed certificate and `PGBACKREST_REPO1_STORAGE_CA_FILE`, bucket creation, then `sudo env SCALIA_CI_PODMAN=1 SCALIA_VM_TESTS=1 bun test tests/integration/backup-reliability.test.ts apps/agent/test/vm-database-restore.test.ts`), plus `tests/integration/backup-reliability.test.ts` with one smoke test (`db.create` and a full backup against the local store) skipped unless `SCALIA_CI_PODMAN=1` (the job calls `tests/integration/support/pgbackrest-env.sh`, one script that the Magalu test VM runs by hand the same way, so the steps are checked before the first GitHub run)

---

## Phase 3: User Story 1 - Fast, predictable backup and restore (P1)

**Goal**: the generated pgBackRest config bundles small files, sizes parallelism per command from the VM's vCPUs, and is applied to existing databases without touching their data.

**Independent test**: the unit tests of T012 and T015 in CI, the integration scenarios of T017 in the `pgbackrest-integration` job, and the manual timing gate of T045.

- [X] T012 [P] [US1] Extend `apps/agent/test/postgres.test.ts` with tests tagged `@FR-001` (bundling on, for every backup type), `@FR-002` (no block incremental), `@FR-003` (with 1, 2 and 8 vCPUs: restore `process-max` equals the vCPUs, backup `process-max` is half rounded down and never below 1, in `[global:restore]` and `[global:backup]`) and `@FR-004` (the same input renders the same text, and the renderer reads no CPU); they fail first
- [X] T013 [US1] Change `renderPgbackrestConfig` in `apps/agent/src/exec/postgres.ts`: take `cpus` as a value, add `repo1-bundle=y`, never `repo1-block`, and the per-command `process-max` sections; keep everything else as it is
- [X] T014 [US1] Pass `hardware.cpus` from the host probe (`apps/agent/src/exec/host-probe.ts`) to the renderer through `apps/agent/src/exec/database.ts` for `db.create` and for the restore configs in `apps/agent/src/exec/database-restore.ts`; the `db.create` contract does not change
- [X] T015 [P] [US1] Write `apps/agent/test/database-config-refresh.test.ts` tagged `@FR-006` with the fake host and the `pgbackrest-before.conf` fixture: the start-up pass rewrites only each database's `pgbackrest.conf`, leaves the unit file, the volume and the repository untouched, and a second pass changes nothing
- [X] T016 [US1] Implement the idempotent start-up refresh in `apps/agent/src/exec/database.ts` (every database unit found under `DATABASE_ROOT`) and call it when `apps/agent/src/exec/agent-exec.ts` starts
- [X] T017 [US1] Add the integration scenarios to `tests/integration/backup-reliability.test.ts`: `@FR-001 @SC-001` object count of the repository after a full backup is far below the file count; `@FR-003` the logged `restore` and `backup` commands carry the expected `process-max`; `@FR-005 @SC-002` an unbundled full plus a bundled incremental on top restore and pass `pgbackrest verify`, for every backup in the repository; `@FR-006` a database with the `pgbackrest-before.conf` config backs up with the new options after the refresh (done in `tests/integration/backup-reliability.test.ts`, scenes 1 to 3, run on the Magalu test VM: the bundle, the real `process-max`, and the old config that adopts the new one with both backups restoring and verifying)

---

## Phase 4: User Story 2 - Backup facts reach the panel (P2)

**Goal**: the agent reports the last backup, the archive lag and the failures; the panel stores them and the alert rules use them.

**Independent test**: T018, T021, T023, T026 and T027 in CI; the facts of a real database in the scenarios of T042.

- [X] T018 [P] [US2] Extend `apps/agent/test/database-facts.test.ts` (create it) with tests on the T005 fixtures tagged `@FR-007` (end time and type of the last backup from `pgbackrest-info.json`) and `@FR-008` (lag as the wait of the oldest unarchived segment and 0 when none waits, failures since the last success, last archived time); they fail first
- [X] T019 [US2] Implement `apps/agent/src/exec/database-facts.ts`: pure parsers for the `pgbackrest info --output=json` output and the `pg_stat_archiver` row, plus `collectFacts(instance)` through the command runner (`podman exec` into the database unit, `psql` for the archiver and for the count of segments waiting)
- [X] T020 [US2] Handle `db.backupFacts` in the exec layer: it is a query, not an operation (it answers with data, and the panel must not send it), so it is in `QUERY_NAMES`, `ExecQuery` and `ExecReply` of `packages/contracts/src/agent-exec.ts` and runs in `apps/agent/src/exec/queries.ts` through `collectAllFacts` (every database with a `pgbackrest.conf` under `DATABASE_ROOT`; one that cannot be read goes in `unreadable`). Done with T018 and T019; the contract tests are in `packages/contracts/test/backup-facts.test.ts`
- [X] T021 [P] [US2] Write `apps/agent/test/backup-facts-push.test.ts` tagged `@FR-008`: with the test clock, one report per minute per database; a database whose facts cannot be read is logged and the others still go
- [X] T022 [US2] Implement `apps/agent/src/net/backup-facts-push.ts` mirroring `apps/agent/src/net/metrics-push.ts` (exec socket, own connection, `RECONNECT`), with the interval as a `Schedule`/`Duration` value of one minute, and start it from `apps/agent/src/main.ts`
- [X] T023 [P] [US2] Write `apps/api/test/backup-facts-rpc.test.ts` with the in-memory store, tagged `@FR-007` (stored from one report), `@FR-009` (a report outside the contract is refused with cause and fix and nothing is stored) and `@FR-010` (a database that is not on the reporting VM is refused and nothing is stored)
- [X] T024 [US2] Add the `agent.backupFacts` handler to `apps/api/src/agent/rpc.ts` following `agent.metrics` (the database must belong to the VM, else `AgentRefusal` with the cause and `Fix:` in one sentence) and register `AgentBackupFactsRpc` in the server layer (the handler is `agentBackupFactsHandlers`, a group of its own joined in `apps/api/src/agent/route.ts`, so the handler sets that predate it need no `BackupFactsRows`; the service is passed through `makeServerLayer` as `backupFacts` and provided by `index.ts`. A batch is not refused whole: the reports of the VM are stored and the others refused with their cause and fix)
- [X] T025 [US2] Finish `recordBackupFacts` in `apps/api/src/rpc/pg-store.ts`: `facts_reported_at` is the panel's clock; a report with `lastBackup` null does not erase `last_backup_at`; a repeated or out-of-order report does not move `last_backup_at` backwards (done with T010: `recordBackupFacts` became `BackupFactsRows.record`; `facts_reported_at` is the panel's clock, a report with no backup keeps `last_backup_at`, an older one never moves it back)
- [X] T026 [P] [US2] Write `apps/api/test/backup-facts-db.test.ts` (runs in CI with the T003 service) tagged `@FR-007`, `@FR-010` (the guard is in the SQL: zero rows means refusal) and `@SC-003` (a backup's time is stored within 2 minutes, with the test clock and the real monitor schedule) (FR-007 and FR-010 are done with T010; `@SC-003` waits for the monitor feed of T029) (done: `@FR-007` and `@FR-010` with T010 in `backup-facts-db.test.ts`; `@SC-003` in `tests/integration/backup-facts-flow.test.ts`, which runs the agent's loop and the panel's handler together under the test clock and needs no database, so it runs in the default CI job)
- [X] T027 [P] [US2] Write `apps/api/test/backup-monitor.test.ts` tagged `@FR-011` (a backup older than the RPO with the WAL archived on time raises no `backup_stale`; no backup recorded raises it), `@FR-012` (a 6 minute lag raises `wal_lag` with the lag in its cause), `@FR-013` and `@SC-007` (3 minutes without a report raises the unknown-state alert and the last lag is not trusted), `@FR-014` (no lag or unknown alert for 15 minutes before the first full backup, then they apply) and `@SC-004` (10 evaluations in a row without `backup_stale` when the WAL is current)
- [X] T028 [US2] Change `evaluateBackup` in `apps/api/src/databases/monitor.ts`: `backup_stale` only when no backup was ever recorded; add the `backup_unknown` kind, the grace of 15 minutes from the database's creation until its first full backup, and the 3 minute rule on `facts_reported_at`; keep the alert going to the log (the older `apps/api/test/monitor.test.ts` and `jobs-routines.test.ts` changed two expectations and one scenario because FR-011, approved in the spec, ends the stale-by-age alert; every other expectation there is unchanged and the new state fields were added to their inputs)
- [X] T029 [US2] Feed the new fields into the monitor from `apps/api/src/jobs/backup-health.ts` (`facts_reported_at`, the creation time, the archive fields) and update its tests
- [X] T030 [P] [US2] Add a test to `apps/api/test/` for the web database view mapping (`apps/api/src/rpc/web-procedures.ts`) tagged `@FR-007`: the last-backup field carries the recorded time, and stays empty when no backup was recorded

---

## Phase 5: User Story 3 - The volume survives a store outage (P3)

**Goal**: pending WAL is capped, a drop keeps the database up and raises an alert, and a restore inside the dropped interval is refused.

**Independent test**: T031, T034, T036, T038 and T040 in CI; T042 in the `pgbackrest-integration` job; the real outage on the Magalu VM in T045.

- [X] T031 [P] [US3] Write `apps/agent/test/wal-queue.test.ts` tagged `@FR-015`: `queueLimit(freeBytes)` is 25% of the free space, never below 1 GiB and never above 16 GiB
- [X] T032 [US3] Implement `apps/agent/src/exec/wal-queue.ts` (the pure `queueLimit`) and read the volume's free space on the boundary in `apps/agent/src/exec/database.ts` through the command runner; keep a limit already present in an existing `pgbackrest.conf`
- [X] T033 [US3] Extend the `postgres.test.ts` tests (`@FR-015`) and `renderPgbackrestConfig` in `apps/agent/src/exec/postgres.ts` with `archive-async=y`, a `spool-path`, `archive-push-queue-max` (the value passed in) and `archive-push-batch-size` set to a quarter of the limit rounded down to whole 16 MiB segments, at least one; check that `/var/spool/pgbackrest` exists with owner `postgres` in `images/postgres` and edit `images/postgres/Containerfile` only if it does not
- [X] T034 [P] [US3] Extend `apps/agent/test/database-facts.test.ts` with `@FR-016`: the drop warning read from `postgres-log-drop.txt` gives `walDroppedAt`, and a log without it gives null
- [X] T035 [US3] Add `walDroppedAt` to `collectFacts` in `apps/agent/src/exec/database-facts.ts`, reading the database container's log of the last 24 hours (`podman logs --since 24h --timestamps`) and matching the warning text recorded in D6
- [X] T036 [P] [US3] Extend `apps/api/test/backup-facts-db.test.ts` with `@FR-017` (a drop after the last full backup opens the interval with the earliest time) and `@FR-018` (a full backup after the drop closes it with that backup's end time; an incremental does not; an older warning is ignored; a new drop replaces a closed interval) (done with T010 in `apps/api/test/backup-facts-rules.test.ts` (pure) and `apps/api/test/backup-facts-db.test.ts` (the same transitions in the database))
- [X] T037 [US3] Implement the interval rules of data-model.md in `recordBackupFacts` (`apps/api/src/rpc/pg-store.ts` and the in-memory port in `apps/api/src/rpc/store.ts`) (done with T010: the interval rules are in `applyBackupFacts`)
- [X] T038 [P] [US3] Extend `apps/api/test/backup-monitor.test.ts` with `@FR-017` and `@FR-018`: the `wal_dropped` alert while the interval is open, with the time PITR is lost from and the fix; it clears when the interval closes (done with T027 and T028: `wal_dropped` is in `backup-monitor.test.ts` and `monitor.ts`, and `backup-health.ts` feeds `wal_gap_from` and `wal_gap_to`)
- [X] T039 [US3] Add the `wal_dropped` kind to `apps/api/src/databases/monitor.ts` and feed `wal_gap_from` and `wal_gap_to` from `apps/api/src/jobs/backup-health.ts` (done with T027 and T028: `wal_dropped` is in `backup-monitor.test.ts` and `monitor.ts`, and `backup-health.ts` feeds `wal_gap_from` and `wal_gap_to`)
- [X] T040 [P] [US3] Write `apps/api/test/restore-gap.test.ts` tagged `@FR-020`: a point in time inside the interval is refused before any operation is sent to the agent, with the cause and the time from which a restore is possible; a point outside is not refused
- [X] T041 [US3] Add the refusal to `apps/api/src/databases/restore.ts` with the rule "`wal_gap_from <= T` e (`wal_gap_to` é nulo ou `T < wal_gap_to`)"
- [X] T042 [US3] Add the outage scenarios to `tests/integration/backup-reliability.test.ts`: `@FR-019` below the limit nothing is dropped, and when the store returns the pending WAL arrives in order without duplicates or gaps and the lag returns to 0 within 5 minutes; `@FR-016 @SC-005` above the limit (lower the limit in the generated `pgbackrest.conf`, stop the store, force WAL beyond twice the limit) the database keeps accepting writes, `pg_wal` stays below the limit plus one batch and the facts report the drop; `@SC-006 @FR-018` a full backup after the drop and a PITR to a later point work (done, scenes 4 and 5: below the cap nothing is dropped and the lag returns to zero; above it the database stays writable, the queue is bounded, the drop shows in the facts and a full backup afterwards restores PITR. The test lowers the cap to 32 MiB to make the drop quick and puts the agent's cap back after the outage, because pgBackRest counts the queue in whole 16 MiB segments and would otherwise drop the backup's own segment)

---

## Phase 6: Polish and cross-cutting

- [X] T043 Run what CI runs, locally and with the database: `bunx biome ci .`, `bun run typecheck`, `bun test` with and without `SCALIA_DB_URL`, and `BEYOND_BASE=origin/main beyond ai check` (it must report no failure, and every FR and SC of this spec must have a tagged test); fix, never skip (done: `bunx biome ci .` 0, `bun run typecheck` 0, `bun run test` 0 on a fresh migrated database with 1488 + 337 passing, and `beyond ai check tests tokens spec coverage` silent after the developer approved the three assertion changes, recorded in `.specify/memory/overrides.md`)
- [X] T044 Check the `pgbackrest-integration` job as far as it can be checked off GitHub: run `tests/integration/backup-reliability.test.ts` and `apps/agent/test/vm-database-restore.test.ts` on the Magalu VM against a local SeaweedFS the same way the job does; record what only the first GitHub run can confirm in `docs/operations/ci.md` (done on the Magalu test VM with the same script and files as the job; what only GitHub can confirm is in `docs/operations/ci.md`. The real run found five defects the unit tests could not see: the `modification` column of `pg_ls_archive_statusdir()`, the WAL archived before `stanza-create` (db.create now wakes the archiver with a WAL switch), the archive lock that blocks `stanza-create` against a remote store ([050], now retried), the spool directory the postgres user cannot create in the volume (now the image's `/var/spool/pgbackrest`), and a store that could not be restarted)
- [X] T045 Manual gate on the Magalu VM: median of 3 full backups and 3 full restores of a database of about 200 MB (SC-001: at most 90 s and 30 s) and a real outage with the egress to the store blocked (SC-005); record the numbers in `specs/001-foundation-mvp/gate-report.md`; then stop the VM and delete its key file (done: against the real Magalu bucket, 190 MB, 2 vCPUs, the agent's own config, three runs each: full backup median 34.5 s (target 90 s, before 319 s) and full restore median 6.4 s (target 30 s, before 158 s). The real outage with the egress to the Magalu bucket blocked was not repeated; the outage scenes ran against the local store on the same VM. Recorded in `specs/001-foundation-mvp/gate-report.md`; the VM is stopped and its key file deleted)
- [X] T046 Update the documents: close the backup rows of `docs/debt.md` that this feature fixes and add what remains (the backup-age alert awaits the schedule), describe the gap rule in `docs/operations/runbook-restore.md`, and set the new CI jobs in `docs/operations/ci.md` (done: the two backup rows of `docs/debt.md` are closed, two new rows say what remains (the backup-age alert awaits a scheduler; a drop while the agent is down for 30 minutes is not seen), `docs/operations/runbook-restore.md` describes the interval, and `docs/operations/ci.md` describes the job)
- [ ] T047 Run `ponytail-review` on the diff and apply what it finds, then commit in English grouped by subject, each ending with the attribution line

---

## Dependencies and order

- Setup (T001 to T005) before everything; T001 to T003 before any test that needs the database; T004 before T013; T005 before T018 and T034.
- Foundational (T006 to T011) blocks all stories. T006 before T007 and T018 to T025; T009 before T010; T011 before T017 and T042.
- **US1** needs only Setup and Foundational. **US2** needs Foundational. **US3** needs US2 (T019, T024, T025, T028, T029) and the renderer change of T013.
- Inside a story, the test task comes first and must fail, then the code that makes it pass.

## Parallel opportunities

- T004 and T005 (different files, different machines), T006 and T007, T008 and T009.
- Per story, the `[P]` tests are in different files and can be written together: US1 T012 and T015; US2 T018, T021, T023, T026, T027, T030; US3 T031, T034, T036, T038, T040.
- The documents (T046) and the manual gate (T045) are independent of each other.

## Implementation strategy

1. **MVP**: Setup, Foundational and US1. It fixes the measured problem (319 s and 158 s) with the smallest change and has its own CI coverage.
2. **Increment 2**: US2. It makes the existing alerts true; no other story works without it.
3. **Increment 3**: US3. It adds the WAL limit only after the facts and the alert exist, so no WAL is ever dropped silently.
4. Polish and the manual gate close the feature; the gate report records the real timing.
