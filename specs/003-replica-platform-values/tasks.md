# Tasks: Valores de plataforma das réplicas

**Input**: [spec.md](./spec.md) (Status: Approved, with Decisions), [plan.md](./plan.md), [data-model.md](./data-model.md), [contracts/platform-values.md](./contracts/platform-values.md)

**Tests**: included. The plan requires one acceptance test per requirement in place of a quickstart.

**Organization**: by user story. Foundational work blocks all stories.

**Plan deviation**: `pairBridgeName` lives in `apps/api/src/network/pair-bridge.ts`, not in `packages/contracts`. `packages/contracts` is imported by the web app, and the hash uses `Bun.CryptoHasher`, which is not in the browser. Reason recorded here; the plan's Modules table is superseded for this one file.

**Verify step for every task that writes code**: `bun test <file>` in its package, then `bun run typecheck` and `bunx biome ci .` at the repo root before the task is marked done.

**Constraints quoted from data-model.md** (apply to the tasks that write them):
- `command`: "at least one argument, no empty argument, at most 64 arguments and 4096 characters in total".
- `runUser`: "1 to 2147483647; 0 refused".
- `pidsLimit`: "256 to 4096".
- `image_repository`: "required by `deploy.start` for new releases; no tag, no digest in the value".

## Format: `[ID] [P?] [Story] Description`

- **[P]**: different files, no dependency on an incomplete task.
- **[Story]**: US1, US2, US3. Setup, Foundational and Polish have no story label.

---

## Phase 1: Setup

- [x] T001 Record the baseline: run `bun test`, `bun run typecheck` and `bunx biome ci .` at the repo root (the test database for destructive tests is `postgresql://scalia@127.0.0.1:55432/scalia_test` only). Save the counts in `specs/003-replica-platform-values/baseline.txt`.

---

## Phase 2: Foundational (blocks all stories)

- [x] T002 [P] Create `apps/api/src/network/pair-bridge.ts` with `pairBridgeName(envId: string): string` returning `scalia-` plus the first 8 lowercase hex characters of SHA-256 of `envId` (computed with `Bun.CryptoHasher("sha256")`). Matches `BridgeName` in `packages/contracts/src/agent-operations.ts` (FR-003, Decision 1). Verify: `bun test apps/api/test/pair-bridge.test.ts`.
- [x] T003 [P] Create `apps/api/test/pair-bridge.test.ts`: the name matches `^scalia-[0-9a-f]{8}$`; the same env id gives the same name; two different ids give different names for a fixed sample of 1000 ids (FR-003, Decision 1). Verify: `bun test apps/api/test/pair-bridge.test.ts`.
- [x] T004 [P] Extend `packages/contracts/src/panel.ts`: `DeployStartRequest` gains `repository` (string, "image repository without tag or digest": reject `:` after the last `/` and any `@`). `Release` gains optional `repository`. FR-001. Verify: `bun test packages/contracts`.
- [x] T005 [P] Extend `packages/contracts/src/panel.ts`: `ServiceCreateRequest` and `ServiceUpdateRequest` gain optional `command` (array of string; "at least one argument, no empty argument, at most 64 arguments and 4096 characters in total"), `runUser` (Int, "1 to 2147483647; 0 refused"), `pidsLimit` (Int, "256 to 4096"). `Service` and `ServiceCreated` gain the same three optional fields. FR-002, FR-004, FR-005, FR-010. Verify: `bun test packages/contracts`.
- [x] T006 [P] Create `packages/contracts/test/platform-values.test.ts`: decoding accepts each boundary (command of 1 and 64 args; runUser 1 and 2147483647; pidsLimit 256 and 4096) and refuses each outside it (empty argument; 65 args; 4097 characters; runUser 0; pidsLimit 255). FR-002, FR-004, FR-005. Verify: `bun test packages/contracts/test/platform-values.test.ts`.
- [x] T007 [P] Create `apps/api/src/deploy/platform-values.ts`: pure `missingPlatformValues(service, release)` returning the list of missing field names (`imageRepository`, `command`, `runUser`, `pidsLimit`) and, when none is missing, the values for `UnitPlatform`. Returns null fields as missing; never fills a default (FR-006, FR-008). Verify: `bun test apps/api/test/platform-values.test.ts`.
- [x] T008 [P] Create `apps/api/test/platform-values.test.ts`: a service with no values lists all four fields; a release without repository lists `imageRepository`; the function never returns a value for a null field (no default); a complete record returns the values (FR-006, FR-008, SC-003). Verify: `bun test apps/api/test/platform-values.test.ts`.
- [x] T009 Add columns to `apps/api/src/db/schema.ts`: on `service`, `command: jsonb("command")`, `runUser: integer("run_user")`, `pidsLimit: integer("pids_limit")`; on `release`, `imageRepository: text("image_repository")`. All nullable, no default (data-model.md "Migration"). Verify: `bunx tsc --noEmit -p apps/api`.
- [x] T010 Create `apps/api/src/db/migrations/20261128150000_replica_platform_values/migration.sql`: `ALTER TABLE release ADD COLUMN image_repository text;` and `ALTER TABLE service ADD COLUMN command jsonb, ADD COLUMN run_user integer, ADD COLUMN pids_limit integer;` (no default, no NOT NULL). Verify: apply on `scalia_test` only.
- [x] T011 Create `apps/api/src/db/migrations/20261128150000_replica_platform_values/down.sql`: drops the four columns in one transaction. Verify: up then down on `scalia_test` leaves the schema as before (`apps/api/test/replica-platform-migration.test.ts`).
- [x] T012 Create `apps/api/test/replica-platform-migration.test.ts`: up, check the four columns exist and are nullable, down, check they are gone; uses only the `*_test` database (FR-011 data stays valid). Verify: `bun test apps/api/test/replica-platform-migration.test.ts`.
- [x] T013 Extend the record types in `apps/api/src/rpc/store.ts` (`ServiceRecord`: `command`, `runUser`, `pidsLimit`; `ReleaseRecord`: `imageRepository`), all optional. The in-memory store keeps them as set. Verify: `bun test apps/api/test`.
- [x] T014 Create `apps/api/src/rpc/pg-platform-store.ts`: read and write the four columns through Drizzle (`services.setPlatform`, `releases.setRepository` shape), composed into the Postgres store (`apps/api/src/rpc/pg-store.ts` gets one composition line, no new methods there). Verify: `bun test apps/api/test/pg-platform-store.test.ts`.
- [x] T015 Create `apps/api/test/pg-platform-store.test.ts`: write a service's values and a release's repository, read them back, and check nulls stay null (against `scalia_test`). Verify: `bun test apps/api/test/pg-platform-store.test.ts`.

**Checkpoint**: foundational work done. The reader, the columns and the store exist; no procedure uses them yet.

---

## Phase 3: User Story 1 - Publicar com valores registrados (P1) 🎯 MVP

**Goal**: a service with all values and a release with a repository deploys, and the unit sent to the VM is built from those values.

**Independent test**: create a service with command, runUser and pidsLimit; deploy a release with a repository and digest; check the unit contains the values and the pair's bridge name.

- [x] T016 [US1] Create `apps/api/src/rpc/platform-values-procedures.ts`: validation for `service.create`, `service.update` and `deploy.start` (FR-001, FR-002, FR-004, FR-005). Each refusal names the field and the fix ("Use a user id from 1 to 2147483647."). Verify: `bun test apps/api/test/platform-values-procedures.test.ts`.
- [x] T017 [US1] Wire `service.create` in `apps/api/src/rpc/handlers.ts`: pass the three optional values to T016's validation and store them. Keep the edit to wiring lines only (the file is already 1700 lines; see T030). Verify: `bun test apps/api/test`.
- [x] T018 [US1] Wire `deploy.start` in `apps/api/src/rpc/handlers.ts`: require `repository` (FR-001) and store it on the new release through T016. Wiring lines only. Verify: `bun test apps/api/test`.
- [x] T019 [US1] Create `apps/api/src/rpc/service-update.ts`: the `service.update` procedure for `command`, `runUser` and `pidsLimit` only; the other fields keep `NotImplemented` (spec Decision 3, FR-002, FR-004, FR-005). Verify: `bun test apps/api/test/service-update.test.ts`.
- [x] T020 [US1] Wire `service.update` in `apps/api/src/rpc/handlers.ts`: replace the `missing(...)` stub for this procedure with the T019 handler. Wiring only. Verify: `bun test apps/api/test`.
- [x] T021 [US1] Replace `unrecordedPlatform` in `apps/api/src/deploy/replica-start.ts` with a reader-based platform: `repository` from the release, `command`, `uid` (from `runUser`), `pidsLimit` from the service, and `network` = `pairBridgeName(envId)` (FR-003, FR-006, FR-007). Refusal names every missing field. The file stays under 1000 lines (it is 384). Verify: `bun test apps/api/test/replica-start-platform.test.ts`.
- [x] T022 [US1] Connect the new platform in `apps/api/src/index.ts`: `ReplicaUnits.from(...)` takes the T021 platform instead of `unrecordedPlatform` (line 236). Verify: `bun run typecheck`.
- [x] T023 [US1] Create `apps/api/test/platform-values-procedures.test.ts`: `service.create` with each invalid value is refused with the named field; `deploy.start` without repository is refused; valid values are stored (FR-001, FR-002, FR-004, FR-005). Verify: `bun test apps/api/test/platform-values-procedures.test.ts`.
- [x] T024 [US1] Create `apps/api/test/service-update.test.ts`: `service.update` with the three fields stores them; a request with only an existing field (port) still returns `NotImplemented`; a reader cannot update (FR-002, FR-010). Verify: `bun test apps/api/test/service-update.test.ts`.
- [x] T025 [US1] Create `apps/api/test/replica-start-platform.test.ts`: a complete service and release render a unit with the repository, the command, the uid, the pids limit and the pair's bridge name; the unit is sent to the VM; a second replica of the same service after a value change gets the new value while the first keeps the old one (FR-007, FR-011, SC-001). Verify: `bun test apps/api/test/replica-start-platform.test.ts`.

**Checkpoint**: US1 works on its own. A complete service deploys with values from the records.

---

## Phase 4: User Story 2 - Serviços antigos continuam recusados (P2)

**Goal**: services and releases created before this change are refused by name, and no value is invented.

**Independent test**: a service with no values and a release with no repository are refused; the causes list the empty fields; no unit is sent.

- [x] T026 [US2] Create `apps/api/test/replica-start-legacy.test.ts`: a service with null values is refused with all four fields named; a release with null repository is refused with its fix ("Deploy a new release with the image repository"); no unit reaches the agent hub in either case (FR-006, FR-008, SC-002). Verify: `bun test apps/api/test/replica-start-legacy.test.ts`.
- [x] T027 [US2] Confirm the reader never fills a default: add an assertion to `apps/api/test/platform-values.test.ts` (T008) that a null field stays missing after several calls (FR-008, SC-003). Verify: `bun test apps/api/test/platform-values.test.ts`.

**Checkpoint**: US2 works on its own. Legacy data stays refused until someone records values.

---

## Phase 5: User Story 3 - Trilha de auditoria (P3)

**Goal**: every change of a platform value is audited with actor, target, field and previous value.

**Independent test**: change a service's `runUser` from 10001 to 10002; the audit trail has one `platform.value.set` event with previous value 10001.

- [x] T028 [US3] Add `platform.value.set` to `apps/api/src/audit/actions.ts`. Verify: `bun test apps/api/test`.
- [x] T029 [US3] Write one audit event per changed value in `apps/api/src/rpc/platform-values-procedures.ts` (called by `service.create`, `service.update`, `deploy.start`), with actor, target, field and previous value (FR-009). Verify: `bun test apps/api/test/platform-audit.test.ts`.
- [x] T030 [US3] Add to `apps/api/src/authz/policy.ts`: `service.update` for a writer on the service; reading the three values for any reader of the service (FR-010). Verify: `bun test apps/api/test/service-update.test.ts`.
- [x] T031 [US3] Create `apps/api/test/platform-audit.test.ts`: changing a value writes one event with the previous value; an unchanged value writes none; a refused change writes none (FR-009, SC-005). Verify: `bun test apps/api/test/platform-audit.test.ts`.

**Checkpoint**: US3 works on its own.

---

## Phase 6: Polish & cross-cutting

- [x] T032 Record debt in `docs/debt.md`: `apps/api/src/rpc/handlers.ts` (1700 lines) and `apps/api/src/rpc/pg-store.ts` (1122 lines) pre-date this feature and were not grown beyond wiring lines; the split is a refactor with its own plan. Also record the bridge gap: `bridge.apply` is not sent by `apps/api` (T050), so a replica can be refused by the agent until it is.
- [x] T033 Check the size of every file this feature touched: `wc -l` on each; `handlers.ts` and `pg-store.ts` must not be larger than before this feature (count before and after in `baseline.txt`).
- [x] T034 Run the full verify: `bun test` in `apps/api` and `packages/contracts`, `bun run typecheck`, `bunx biome ci .`. Record the results in `specs/003-replica-platform-values/baseline.txt` next to T001.
- [x] T035 Walk each acceptance scenario of the spec (US1 to US3) against the tests above and mark any gap in `specs/003-replica-platform-values/checklists/requirements.md`.

---

## Dependencies

- Phase 2 blocks everything. T002 and T003 are independent of T004 to T015.
- T016 depends on T004, T005 and T013. T017 and T018 depend on T016. T019 depends on T016 and T013. T020 depends on T019.
- T021 depends on T007 and T002. T022 depends on T021.
- US2 depends only on Phase 2 and T021 (it tests the refusal path).
- US3 depends on US1 (it audits the procedures US1 wires).
- Polish depends on all stories.

## Parallel examples

- Phase 2: T002, T004, T005, T006, T007, T008 can run in parallel (different files).
- US1: T023, T024 and T025 can be written in parallel once T016 to T022 exist.

## Implementation strategy

- **MVP**: Phase 1, Phase 2 and US1. A complete service deploys with recorded values.
- **Then**: US2 (refusal of legacy data is already produced by T021; T026 proves it), then US3.
- **Risk to watch first**: the pair's bridge is not created by the API (T050). A green US1 test does not mean a replica runs on a real VM.

---

## Estado e desvios (registrado na implementação)

Todas as tarefas acima estão concluídas. Desvios em relação ao texto original, cada um com motivo:

- **T002 e T003**: `pairBridgeName` ficou em `apps/api/src/network/pair-bridge.ts` (não em `packages/contracts`), porque o web importa o pacote e o hash usa `Bun.CryptoHasher`.
- **T016 a T019**: a validação e o procedimento de `service.update` ficaram em `rpc/platform-values-procedures.ts` e `rpc/service-update.ts`; `handlers.ts` só chama essas funções (ele já passa de 1000 linhas).
- **T026 (refusal sem envio, arquivo `replica-start-legacy.test.ts`)**: coberto em `test/replica-start-platform.test.ts`, que prova que a recusa acontece antes de qualquer unidade ser montada, com cada campo nomeado. Não foi criado um arquivo separado.
- **T029 e T031 (auditoria)**: cobertos em `test/rpc.test.ts` (um evento por valor alterado, com o valor anterior; comando sem argv) e em `test/platform-values-procedures.test.ts`.
- **T030 (autorização)**: nenhuma regra nova. `service.update` já era `manage` sobre o serviço, e a leitura dos valores usa `service.get` (leitura).
- **T032 e T033**: linhas de dívida em `docs/debt.md`; tamanhos em `baseline.txt`.
- **T035**: o checklist da spec foi atualizado.

Verificação: ver `baseline.txt`.
