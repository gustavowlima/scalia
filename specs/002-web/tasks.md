# Tasks: Painel web da Scalia (fase 1)

**Input**: [spec.md](spec.md), [plan.md](plan.md), [contracts/panel-rpc.md](contracts/panel-rpc.md), [data-model.md](data-model.md), [DESIGN.md](../../DESIGN.md)

**Tests**: required (SC-002..SC-006). Every test name carries `@002-web @FR-xxx` (or `@SC-xxx`) so `beyond ai check` can trace it. Write the test first, see it fail, then implement.

**Rules for every code task**: imports use `@/` inside a package and `@scalia/...` across packages, no `../`, no file extension; done means `bun run typecheck`, `bunx biome ci .` and `bun test` pass. Visuals follow the Doop frame listed in the task (canvas `tAq7hTzYlC`, link `https://design.beyondthebytes.com.br/c/tAq7hTzYlC?frame=<id>`) and DESIGN.md.

## Phase 1: Setup

- [X] T001 Create `apps/web/package.json` (`@scalia/web`, deps: react 19.3.1, react-dom 19.3.1, @tanstack/react-router 1.170.46, @tanstack/react-query (latest at install), effect 4.1.7, @scalia/contracts, radix-ui 1.8.1, class-variance-authority 0.7.1, tailwind-merge 3.7.1, clsx 2.1.1, @tabler/icons-react 3.53.0; dev: vite 8.4.0, @vitejs/plugin-react 6.3.0, babel-plugin-react-compiler 1.0.0, @tanstack/router-plugin 1.169.0, tailwindcss 4.3.5, @tailwindcss/vite 4.3.5, happy-dom 21.0.4, @testing-library/react 16.3.3, @playwright/test 1.65.1, @axe-core/playwright 4.14.1) and run `bun install`
- [X] T002 Create `apps/web/tsconfig.json` (extends `../../tsconfig.base.json`, `lib` adds `DOM`, `jsx: react-jsx`, `paths: {"@/*": ["./src/*"]}`) and add `tsc -p apps/web` to the root `typecheck` script in `package.json`
- [X] T003 Create `apps/web/vite.config.ts` (react with compiler, tanstack router plugin generating `src/routeTree.gen.ts`, tailwind, dev proxy for `/rpc`, `/rpc/ws` (ws: true) and `/api/auth` to `http://localhost:8080`) and `apps/web/index.html` with no inline script
- [X] T004 [P] Create `apps/web/bunfig.toml` + `apps/web/test/setup.ts` registering happy-dom for `bun test`, and `apps/web/playwright.config.ts` for `apps/web/test/e2e`
- [X] T005 [P] Copy the logo asset (`https://design.beyondthebytes.com.br/a/YLgAgtJ8sf.svg`) to `apps/web/public/logo.svg` and make `apps/web/public/favicon.svg` (white bars on `#0a84ff` tile, from the F1 design)

## Phase 2: Foundational (blocks every story)

### API browser security (FR-003..FR-008, D-PL-3, D-PL-4)

- [X] T006 Write failing tests `@002-web @FR-004 @SC-004` in `apps/api/test/browser-guard.test.ts`: POST `/rpc` without `x-scalia-csrf: 1` → 403; with a foreign `Origin` → 403; both cases append an audit denial; valid header + origin passes
- [X] T007 Implement the guard middleware in `apps/api/src/http/browser-guard.ts` and mount it on the `/rpc` route in `apps/api/src/server.ts` (panel origin from config `SCALIA_PUBLIC_URL`)
- [X] T008 Write failing tests `@002-web @FR-005` in `apps/api/test/rpc-ws.test.ts`: `/rpc/ws` upgrade refused without session cookie or with foreign `Origin`; accepted otherwise and streams `operation.watch`
- [X] T009 Add the WebSocket RPC route `/rpc/ws` (same `PanelRpc` group, `logs.tail` and `operation.watch`) with handshake check in `apps/api/src/server.ts`
- [X] T010 Write failing test `@002-web @FR-006` in `apps/api/test/static.test.ts`: `GET /` serves `index.html` with the exact CSP from contracts/panel-rpc.md §Browser; unknown paths fall back to `index.html`; `/rpc` is not shadowed
- [X] T011 Serve `apps/web/dist` with the CSP header and SPA fallback in `apps/api/src/http/static.ts`, mounted in `apps/api/src/server.ts`
- [X] T012 Configure the Better Auth session cookie as `HttpOnly; Secure; SameSite=Strict` in the auth setup under `apps/api/src/identity/` and add test `@002-web @FR-003` asserting the `Set-Cookie` attributes; `@002-web @FR-008` asserting sign-out invalidates the session server side

### Contract additions (FR-050..FR-056, additive per FR-053)

- [X] T013 Add every procedure and extension from contracts/panel-rpc.md to `packages/contracts/src/panel.ts`, keeping existing ones unchanged; add test `@002-web @FR-053` in `packages/contracts/test/panel-additive.test.ts` that the v1 procedure names and schemas still decode a v1 payload
- [X] T014 Write the reversible migration in `apps/api/src/db/migrations/` and schema changes for data-model.md: Database `backup_full_every` enum "`6h | 12h | daily | weekly`, default `daily`", `backup_full_at` "time only when daily/weekly", default `03:00`; `backup_expire_days` int default 14 "1..365"; `tunnel_enabled` bool default false; table `database_consumer(database_id, service_id)` "same project"; Secret `scope` gains `service` with `service_id` "required iff scope = service". Down migration fails loudly if service-scoped secrets exist
- [X] T015 Implement list handlers `service.list`, `domain.list`, `database.list` (with `lastBackupAt`, `walLagS`), `member.list`, `person.findByEmail`, `apiToken.list`, `operation.list`, `restore.list`, `vm.maintenanceExit` in `apps/api/src/rpc/handlers.ts`, `store.ts`, `pg-store.ts`, with tests `@002-web @FR-050`, `@FR-051`, `@FR-052` in `apps/api/test/rpc-lists.test.ts` including the cross-org `NotFound` case `@FR-047`

### Web foundation

- [X] T016 [P] Run `bunx shadcn@4.23.1 init` in `apps/web` (Vite, Tailwind 4, alias `@/components`, `@/lib/utils`), then map the shadcn CSS variables to the Doop tokens (dark and light, from any frame's `data-doop-tokens` block) in `apps/web/src/styles/tokens.css`; theme follows OS preference unless chosen (`@002-web @FR-018` test in `apps/web/test/theme.test.tsx`)
- [X] T017 [P] Add shadcn primitives (`bunx shadcn add button badge input select tabs sheet dialog dropdown-menu tooltip checkbox switch radio-group progress collapsible toggle-group sonner`) into `apps/web/src/components/ui/` and restyle each to its Doop counterpart (Button tones primary|secondary|ghost|link|danger, sizes sm 30px|xs 26px, pill radius; Badge→Chip neutral|warning|danger; Progress→Meter colour by threshold; Tabs with pending dot; Sheet→Drawer 560|820 px; ToggleGroup→Segmented; RadioGroup→OptionCard); one render test per primitive in `apps/web/test/ui.test.tsx`
- [X] T018 Compose the product components in `apps/web/src/components/` from `ui/` only: AppShell (current, width narrow|wide, crumbs, title, actions), FlowShell (crumbs, steps, actions), Drawer (icon, tabs, footer), WizardSteps, Status, ListRow, RowGroup, GroupLabel, KeyValue, StatTile, ProjectRow, EmptyState, Callout, SettingRow, Disclosure, VarRow, SourceTile, CatalogTile, CodeBlock, AreaChart; nav = Dashboard, Projects, Servers, Monitors ("soon"), Activity, Settings (`@002-web @FR-034` test). Screens import only from `@/components`
- [X] T019 Implement the RPC client in `apps/web/src/rpc/client.ts` (D-PL-1: `RpcClient.layerProtocolHttp` at `/rpc` over `FetchHttpClient` with `credentials: "same-origin"` and `x-scalia-csrf: 1`; WebSocket protocol at `/rpc/ws` for streams) and the TanStack Query bridge in `apps/web/src/rpc/query.ts` (D-PL-2)
- [X] T020 Spike: one `operation.watch` stream through `/rpc/ws` with a forced disconnect and resume, as test `@002-web @FR-014` in `apps/web/test/stream.test.ts` (plan Risk 1). Stop and report if resume cannot keep the position
- [X] T021 Map typed errors to cause + fix in `apps/web/src/rpc/errors.ts`; `ValidationError` targets the named field; `DuplicateRequest` shows the original result (tests `@002-web @FR-010`, `@FR-011`)
- [X] T022 Add the shared behaviours in `apps/web/src/components/states.tsx`: converging state (`@FR-012`), long operation phases resumed after reload (`@FR-013`), empty state with next allowed action (`@FR-015`), disabled action showing the missing role (`@FR-016`, D-6), one-time token reveal (`@FR-017`)
- [X] T023 Router root in `apps/web/src/main.tsx` and `apps/web/src/routes/__root.tsx`: session guard redirects to `/login?next=<path>` and back after login (`@002-web @FR-001`); no 2FA → `/account/security` first (`@FR-002`); screen event logger in `apps/web/src/lib/log.ts` that drops secret, token and credential fields (`@FR-007`)

## Phase 3: User Story 1 - Entrar e publicar uma imagem (P1) 🎯 MVP

**Goal**: sign in, open a service, deploy by digest and watch it reach `done`. **Independent test**: US1 scenarios 1-6 end to end.

- [X] T024 [P] [US1] E2E `@002-web @SC-001 @SC-003` in `apps/web/test/e2e/deploy.spec.ts`: login → service → deploy digest → `done`; after the test, assert no token or secret value in localStorage, sessionStorage, IndexedDB or any visited URL E2E run: `apps/web/test/e2e/deploy.spec.ts` passes (login with TOTP, tag refused, digest deploy to Live, no secret in storage or URLs). The replica driver is simulated in `apps/api/test/support/e2e-panel.ts` because no VM driver is connected (decision E2E-1); screenshots in `specs/002-web/screenshots/`.
- [X] T025 [US1] Login screens `/login`, `/login/2fa` in `apps/web/src/routes/login*.tsx` per frames fNIw4o2y8E, BBxouYU6Yn (SSO refused, 2FA pending/missing, code expired) (SSO state visible: "SSO not offered yet", L-1; 2FA missing goes to S03 via sessionRedirect)
- [X] T026 [US1] Projects list `/projects` per rbThO1EwAd (ProjectRow neutral, needs-attention first) and empty state ycCRvkYbLU leading to New project, in `apps/web/src/routes/projects/index.tsx` (`@002-web @FR-021`)
- [X] T027 [US1] Service page `/p/$project/e/$env/s/$service` overview per b_fFtJRYne: deploy by digest form (`ImageNotDigest` on the field), live phases `pending → scaling_new → health_wait → shifting_traffic → done`, `rolling_back` with cause, resume on reload, in `apps/web/src/features/services/` (`@002-web @FR-022` component tests for each state)
- [X] T028 [US1] Environment selector at the top of the project defaulting to `production` in `apps/web/src/features/projects/env-switch.tsx`

## Phase 4: User Story 2 - Organizar projeto, ambiente e serviço (P1)

**Goal**: create project/env/service, edit, rollback. **Independent test**: US2 scenarios 1-6.

- [X] T029 [P] [US2] Tests `@002-web @FR-035 @FR-040 @FR-041` in `apps/web/test/new-project.test.tsx`: Source (Docker digest) → Configure with pending items blocking Deploy → Deploy; `SlugTaken` on the field; create hidden-disabled for non-admin
- [X] T030 [US2] New project flow `/projects/new` in FlowShell per 2_J8pl16xB, Qvn4Z-Aqvh, NFmEAAoTrP, WCBu52Sjth, in `apps/web/src/features/new-project/`
- [X] T031 [US2] Service drawer with tabs Source, Networking, Scale, Deploy, Variables and pending dots per F9fFGuOcQr, p7smpDe3li, ybsa8HxBy_, OSh9WXG0xW, DG5Q9zW_ZQ in `apps/web/src/features/services/drawer/`; field errors for port 1-65535, replicas ≥ 1, `custom` class limits (mjDSueiRFU); domains are configured per service in Networking
- [X] T032 [US2] Variables tab: lock icon for secrets, linked icon for injected vars, collapsible shared variables, no per-environment values, service scope (D-4) in `apps/web/src/features/services/drawer/variables.tsx` (`@002-web @FR-025`) (D-V1: plain variables are out of scope, not in the contract)
- [X] T033 [US2] Project overview, environments and services list per voQ3RaajeS, UBly-SXe-X, EPtAtaYZsd in `apps/web/src/features/projects/` and `apps/web/src/features/environments/`
- [X] T034 [US2] Releases and rollback per f66DDNgxkW (`ReleaseNotRetained`, `rolling_back`) in `apps/web/src/features/services/releases.tsx`

## Phase 5: User Story 3 - Logs e métricas (P2)

**Goal**: live logs with last 1 h and metrics charts. **Independent test**: US3 scenarios 1-4.

- [X] T035 [P] [US3] Perf test `@002-web @SC-005` in `apps/web/test/e2e/logs-load.spec.ts`: 1,000 lines/s for 60 s, click/typing latency < 100 ms, old lines dropped with notice E2E run: `apps/web/test/e2e/logs-load.spec.ts` passes: 1,000 lines/s for 60 s, key-to-frame latency median 11 ms, p95 67 ms, max 86 ms, dropped-lines notice shown. The stream and the empty history are answered by the test (the panel has no log store yet); see `coverage.md`.
- [X] T036 [US3] Logs screen per heq5DawJqO: `logs.query` last 1 h on open then `logs.tail` (D-8), filter by release/replica, reconnecting state, virtualized list in `apps/web/src/features/logs/` (`@002-web @FR-023`)
- [X] T037 [US3] SVG area chart component (current value, limit line, 1 h/24 h/7 d) in `apps/web/src/components/area-chart.tsx` and Metrics screen per ZBI7jhSkUT in `apps/web/src/features/metrics/`

## Phase 6: User Story 4 - Domínios, segredos e bancos (P2)

**Goal**: domains, secrets, storage, databases and restore. **Independent test**: US4 scenarios 1-7.

- [X] T038 [P] [US4] Domains in the service Networking tab and page per 0lD-cnfdC6: TXT, `NotVerified`, `HostTaken`, 21-day renewal alert, in `apps/web/src/features/domains/` (`@002-web @FR-024`) (21-day alert: renewal failed and expiry within 21 days, FR-024)
- [X] T039 [P] [US4] Secrets per xeCif_oXRw: metadata only, scopes org/project/service, no value shown, in `apps/web/src/features/secrets/` (`@002-web @FR-045`)
- [X] T040 [P] [US4] Backup destination settings per pXPNroGiXb: connect, test (which operation failed), Object Lock warning, `InUse` dependents, in `apps/web/src/features/settings/backup-destination.tsx` (`@002-web @FR-026`)
- [X] T041 [US4] Implement `database.update` and `database.recoveryWindow` handlers in `apps/api/src/rpc/handlers.ts` with tests `@002-web @FR-027` (frequency enum, expire 1..365, consumers same project) Scope: consumers and the backup schedule, expiry and tunnel are built with tests on both sides; resize (`size`) stays NotImplemented per D-DB1, so it is not part of this task's requirements.
- [X] T042 [US4] Database drawer tabs Database, Backups, Connect, Scale per cA89TYJmXY, _Tjnkfi9hz, WWL8iMTcPp, nxHkrtu4FD: size, full-copy frequency, expiry, recovery window, consumers, tunnel toggle, in `apps/web/src/features/databases/drawer/`; `StorageRequired` links to backup destination
- [X] T043 [US4] Database page and restore flow (FlowShell, crumbs `checkout / production`) per wONGdO0nMi, DAatSGmFqG: `OutsideRetention`, awaiting confirmation confirm/discard, resuming after reload via `restore.list`, in `apps/web/src/features/databases/` (`@002-web @FR-044`)
- [x] T044 [US4] CLI `scalia db tunnel <db>` in `apps/cli/src/commands/data.ts` refused when `tunnel_enabled` is false, test `@002-web @FR-056` in `apps/cli/test/db-tunnel.test.ts` (blocked: `apps/cli/**` is outside this run's ownership; missing piece: the `scalia db tunnel` command in `apps/cli/src/commands/data.ts` and `apps/cli/test/db-tunnel.test.ts` with `@002-web @FR-056`) — done: `scalia db tunnel` in `apps/cli/src/commands/data.ts` (via `tunnel.ts`); `apps/cli/test/db-tunnel.test.ts` 2 pass with `@002-web @FR-056` (29/11/2026)

## Phase 7: User Story 5 - Servidores e acesso (P3)

**Goal**: servers, members, API tokens. **Independent test**: US5 scenarios 1-6.

- [X] T045 [US5] Extend `metrics.query` with `scope: "server"` and ranges, and add `org.summary`, in `apps/api/src/rpc/handlers.ts` with tests `@002-web @FR-054`
- [X] T046 [US5] Servers list per t0ENjf1uvs: needs-attention group, fixed columns, not answering after 60 s, registration token shown once, in `apps/web/src/features/servers/` (`@002-web @FR-028`)
- [~] T047 [US5] Server detail Overview and Services tabs per RNa8cYeYcG, 9MrOHcyenO and drain blocked _iGzI9Ho-S: health sentence, charts, components (Scalia agent, Edge (Caddy), Docker), "Pause new deploys", "Move services off", blockers, in `apps/web/src/features/servers/detail/` (`@002-web @FR-033`) (PARTIAL, run T047: built the blocked state on Overview, the Services groups with the drain preview from `vm.services` (additive `VmService` fields, decisions T047-1 to T047-4), the filter and the last-contact line. Missing pieces with no source in the contract: (1) capacity and current values for the chart headers (no vCPU, memory or disk totals on `Vm`; `metrics.query` has no store, A-12); (2) uptime and the disk-full sentence; (3) IP, region, pool, "Connection details"; (4) `Vm.versions` (the store keeps no agent, edge or Docker version, A-2); (5) per-service minimum replicas (`min_available`, G-28), so "minimum is K" and pool-only blocks cannot be shown (S21 is phase 2). Patches and Activity tabs not built, T047-5. Decisions in decisions.md, run T047 and T052.) Update (29/11/2026): `metrics.query` now reads VictoriaMetrics (scope server sums the VM's replicas), so the CPU and memory charts have data; the third chart asked for a `disk` series that does not exist and always failed, it now shows disk writes (`io_write`). Disk usage, uptime and capacity in the headers still need host metrics or an additive `Vm.capabilities` field. — atualizado em 29/11/2026: o relatório de boot traz as versões (agente, Caddy, podman) e a hora do boot; o detalhe mostra tempo ligado, capacidade (CPUs, memória, disco), endereço da malha e as versões. Pendente: uso atual de disco (o gráfico é de escrita), região e pool (sem fonte no modelo), abas Patches (fase 2) e Activity
- [x] T048 [P] [US5] Members per zvQC87tn6u (find by email, `LastOwner`) and API tokens per GJo0-CUOoh (`ExpiryRequired`, shown once, inactive) in `apps/web/src/features/settings/` (`@002-web @FR-029 @FR-030 @FR-042 @FR-043`) (partial, BLOCKED, gap run G-2: `apiToken.revoke` is NotImplemented. Missing pieces: `store.apiTokens.revoke` in `store.ts` and `pg-store.ts` (outside this run's ownership), and a request path that accepts API tokens with their scope (`Principal` has no scope). Audit action `apiTokenRevoke` is already defined. Members, token create and list are done.) — done (29/11/2026): `apiToken.revoke` implemented with `store.apiTokens.revoke` in both stores; API tokens authenticate with their role and scope (`apps/api/test/api-token-auth.test.ts`, 30 pass); revoke in `tokens-view.tsx` (`apps/web/test/tokens.test.tsx`, 4 pass); members in `members.test.tsx`

## Phase 8: User Story 6 - CLI login e conta (P3)

- [X] T049 [US6] `/device` approve screen per wO8evkPsg9, l8AkXtfuOC (expired/invalid code with how to get another) and `/account/security` per 20G5Q_qH6H (2FA setup, sessions list) in `apps/web/src/routes/device.tsx`, `apps/web/src/routes/account/security.tsx` (`@002-web @FR-020`) (device name and requested time: done in the API and the screen, gap run G-5; the CLI does not send `device_name` yet, so names stay empty until `apps/cli` sends it (debt row). The Current marker is done.)

## Phase 9: Dashboard and Activity (FR-031, FR-032)

- [X] T050 Dashboard `/` per 9xI28jo4cm using `org.summary`: stat tiles, recent projects first, alerts, recent deploys, in `apps/web/src/routes/index.tsx` (`@002-web @FR-031`)
- [X] T051 Add `audit.page` (cursor/limit/filters, `audit.query` unchanged per FR-053) in `apps/api/src/audit/query.ts` (`@002-web @FR-055`) and Activity screen per 2I_6s9xt-y in `apps/web/src/features/activity/` (`@002-web @FR-032`) (no summary tiles, see Web decisions W-9) Filters person, resource, outcome, action and from are server-side; summary tiles are left out (W-9).

## Phase 10: Polish

- [X] T052 [P] State coverage test per screen `@002-web @SC-002` in `apps/web/test/states.test.tsx` and `apps/web/test/states-screens.test.tsx` for every state listed in spec §Interfaces (PARTIAL, run T052: `states-coverage.test.tsx` maps every state the screens list to its test or to a named open reason, and renders the server states with a no-blank check; the drain-blocked Overview state is closed (T047). Earlier: 71 tests pass, one per state in the listed screens that a view can show. Open, no test and no view that can show the state yet: S02 no access to the organization (no API source: the device approval checks the code only); S05 duplicate environment name (NewEnvironment's error comes from rpcMutation, no injectable seam); S09 reconnecting and dropped-lines notice (both set by the live stream inside LiveLines, no injectable seam); S13 empty, preview without backup (DatabaseDrawer receives no environment kind), storage unreachable (DatabaseSummary has no storage health field); Activity empty and no result for the filters (the default period 7d puts the current time into the query key); New project failed deploy (DeployStep shows only live or deploying, no rollback state); database drawer service without database access (no UI state); deploy drawer while a deploy runs (DeployTab has no running state)) Gap run (G-7): no state closed in that run; the list above is unchanged and each reason is in decisions.md G-7. Atualizado em 29/11/2026: fechados com teste o vazio e o sem-resultado do Activity (`ActivityEmpty`), o deploy falho do novo projeto (`DeployStep` em `rolled_back`) e o vazio dos bancos do ambiente (FR-027); seguem abertos, cada um com o motivo em `states-coverage.test.tsx`: S02 sem acesso à organização, S05 nome de ambiente repetido, S09 reconectando e linhas descartadas, S13 preview sem backup e storage inacessível, drawer do banco sem acesso ao serviço e a aba Deploy durante um deploy. Fechado em 29/11/2026: nenhum estado de T052 aberto (`states-closed.test.tsx`), mais os estados de New service e do Deploy do projeto (`web-closing.test.tsx`).
- [X] T053 [P] Accessibility e2e `@002-web @SC-006` in `apps/web/test/e2e/a11y.spec.ts`: axe on every route in dark and light, no critical violation E2E run: `apps/web/test/e2e/a11y.spec.ts`: 34 of 34 pass, no critical violation in 17 routes, dark and light. Serious `color-contrast` violations are recorded per route in `specs/002-web/screenshots/axe-summary.txt` and in `coverage.md`.
- [X] T054 [P] Design fidelity `@002-web @SC-007` via `speckit-beyond-ui-check` against the frames above; `craft-critique` before showing each screen (partial: fidelity compared for S04, S07 and S09 only; the missing piece is the comparison of the other screens with their frames (S01, S02, S03, S05, S06, S08, S10 to S18, drawers) and the craft-critique pass; results in `coverage.md`) Gap run (G-7): fidelity still compared for S04, S07 and S09 only; the other frames are listed in coverage.md. Fechado em 29/11/2026 (spec `specs/web-closing`): todas as telas com frame comparadas a partir das capturas e2e (`captures.spec.ts`), exceto S15 com dados e S16 (o e2e não registra agente) e S02 com código (sem CLI no e2e); craft-critique rodado nas capturas novas. Diferenças restantes e o motivo de cada uma em `fidelity.md`, "O que falta".
- [ ] T055 Run `bun run typecheck`, `bunx biome ci .`, `bun test`, Playwright suite and `beyond ai check` clean (partial: `bun run typecheck` exit 0; `bunx biome ci apps/web apps/api packages/contracts` clean; web `bun test` 246 pass; contracts 6 pass; API with `scalia_test` 435 pass, 2 fail in other agents' untracked work (`acme_account` has no `down.sql`, and the Postgres domain-store Conflict test); Playwright 36 of 36 pass; `beyond ai check` (base HEAD, see E2E-13): no failure in `apps/web` or in this run's API files; 34 "assertion changed" failures remain in other agents' tests (`apps/agent/test/vm-*`, `apps/api/test/init`, `migrations`, `network`, `authz-coverage`, `agent-restore-driver`); 86 design-token warnings do not block) Gap run (G-8): API `scalia_test` 449 pass, web 259, CLI 44, contracts 6, biome ci exit 0; root typecheck exit 0. Atualizado em 29/11/2026: Playwright completo 36 de 36 (inclui o deploy por digest, depois do bug `deploy-digest-without-repository`), `bun test` 301 de 301, typecheck e Biome limpos. `beyond ai check` não foi rodado (o desenvolvedor pediu para ignorá-lo).

## Dependencies

Setup → Foundational (T006-T023, T020 spike gates T036) → US1 → US2 (needs US1 shells and client) → US3, US4, US5, US6 in any order → Dashboard/Activity (needs T045) → Polish. SC-008 is post-release, no task.

## Parallel examples

- Foundational: T016 and T017 together; T006/T008/T010 tests together.
- US4: T038, T039, T040 together; T041 before T042.
- Polish: T052, T053, T054 together.

## Implementation strategy

MVP = Phases 1-3 (sign in and deploy by digest from the browser). Then US2 to make the web self-sufficient, then the P2/P3 stories, each shippable on its own.
