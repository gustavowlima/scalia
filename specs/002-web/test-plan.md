# Test plan · 002-web

Tags: every test carries `@002-web @FR-xxx` (or `@SC-xxx`). "Before" = written before code (endpoint, contract, CLI, logic); "After" = screen tests, Playwright e2e from `apps/web/test/e2e/seed.spec.ts` with an axe check.

| Req | When | Where | Happy path | Main error |
|---|---|---|---|---|
| FR-001 | After | e2e `auth.spec.ts` | open `/projects` without session → `/login` → sign in → back on `/projects` | — |
| FR-002 | After | e2e `auth.spec.ts` | SSO + second factor → projects list | user without 2FA → `/account/security` first |
| FR-003 | Before | `apps/api/test/auth-cookie.test.ts` | sign-up `Set-Cookie` has HttpOnly, Secure, SameSite=Strict | — |
| FR-004, SC-004 | Before | `apps/api/test/browser-guard.test.ts` | panel origin + `x-scalia-csrf: 1` → 200; CLI bearer without Origin → 200 | foreign Origin → 403 + audit denial; no header → 403 |
| FR-005 | Before | `apps/api/test/rpc-ws.test.ts` | `/rpc/ws` opens with session + panel origin | no session → refused; foreign Origin → refused |
| FR-006 | Before | `apps/api/test/static.test.ts` | `GET /` → index.html with the exact CSP | app route falls back to index.html; `/rpc` still 401 |
| FR-007 | After | `apps/web/test/log.test.ts` | screen event logged | secret/token fields dropped |
| FR-008 | Before | `apps/api/test/auth-cookie.test.ts` | sign-out → session gone on the server | — |
| FR-010, FR-011 | After | `apps/web/test/errors.test.tsx` | typed error shows cause + fix | `ValidationError` lands on its field |
| FR-012, FR-013 | After | e2e `deploy.spec.ts` | phases shown until `done`; reload resumes the same operation | failure shows `rolling_back` |
| FR-014 | After | `apps/web/test/stream.test.ts` | stream drop → "reconnecting" → resumes at position | — |
| FR-015..FR-017 | After | `apps/web/test/states.test.tsx` | empty state names next action; token shown once | action without role is disabled with the role named |
| FR-018 | After | `apps/web/test/theme.test.tsx` | follows OS theme | explicit choice overrides |
| FR-020 | After | e2e `device.spec.ts` | approve CLI code → "CLI connected" | expired code → reason + how to get another |
| FR-021 | After | e2e `projects.spec.ts` | list shows only projects with a role | `SlugTaken` on the field |
| FR-022 | After | e2e `deploy.spec.ts` | deploy digest → `done` | tag → `ImageNotDigest` |
| FR-023 | After | e2e `logs.spec.ts` | last 1 h then live lines, filter by release/replica | not a member → not found |
| FR-024 | After | e2e `domains.spec.ts` | add domain → TXT shown | verify before TXT → `NotVerified` |
| FR-025 | After | e2e `secrets.spec.ts` | list shows name/scope/version, never value | invalid name on the field |
| FR-026 | After | e2e `backup-destination.spec.ts` | connect + test ok | test failure names the operation |
| FR-027 | Before | `apps/api/test/rpc-database-backup.test.ts` | `database.update` stores schedule/expiry; `recoveryWindow` returns oldest/latest/lastFull | expiry 0 → `ValidationError`; viewer → `Forbidden` |
| FR-027 (screen) | After | e2e `database.spec.ts` | drawer Backups shows window and saves schedule | `StorageRequired` links to backup destination |
| FR-028, FR-033 | After | e2e `servers.spec.ts` | list + detail Overview/Services | drain blocked shows the blockers |
| FR-029, FR-030 | After | e2e `settings.spec.ts` | add member by email; create token shown once | `LastOwner`; `ExpiryRequired` |
| FR-031 | After | e2e `dashboard.spec.ts` | tiles, recent projects first, alerts, deploys | no projects → empty state |
| FR-032 | After | e2e `activity.spec.ts` | events listed and filtered | denials marked |
| FR-034 | After | `apps/web/test/shell.test.tsx` | nav has Dashboard, Projects, Servers, Monitors (soon), Activity, Settings | — |
| FR-035 | After | e2e `new-project.spec.ts` | Source digest → Configure → Deploy | pending item blocks Deploy |
| FR-040..FR-046 | After | e2e per screen | allowed role sees the action enabled | other roles see it disabled with the role (D-6) |
| FR-047 | Before | `apps/api/test/rpc-lists.test.ts` | — | list from another org → `NotFound` |
| FR-050 | Before | `apps/api/test/rpc-lists.test.ts` | each list returns an array; created service appears | unknown service → `NotFound`; viewer `person.findByEmail` → `Forbidden` |
| FR-051 | Before | `apps/api/test/rpc-lists.test.ts` | `database.list` has `lastBackupAt`, `walLagS` | `vm.maintenanceExit` unknown → `NotFound` |
| FR-052 | Before | `apps/api/test/rpc-lists.test.ts` | — | viewer `restore.list` → `Forbidden` |
| FR-053 | Before | `packages/contracts/test/panel-additive.test.ts` | every v1 procedure still defined; new ones defined | — |
| FR-054 | Before | `apps/api/test/rpc-metrics-summary.test.ts` | `org.summary` has services/healthy/alerts/servers | server metrics for unknown vm → `NotFound` |
| FR-055 | Before | `apps/api/test/audit-paging.test.ts` | `limit` 2 → 2 events + cursor | filter `outcome: denied` returns only denials |
| FR-056 | Before | `apps/cli/test/db-tunnel.test.ts` | tunnel allowed → opens, names the database | off → refused, says "reach from outside" |
| SC-001, SC-003 | After | e2e `deploy.spec.ts` | login → deploy → `done` within budget | no token/secret in storage or URLs |
| SC-002 | After | `apps/web/test/states.test.tsx` | one test per listed state | — |
| SC-005 | After | e2e `logs-load.spec.ts` | 1,000 lines/s for 60 s, input < 100 ms | old lines dropped with notice |
| SC-006 | After | e2e `a11y.spec.ts` | axe on every route, both themes, no critical | — |
| SC-007 | After | `speckit-beyond-ui-check` | screens match their frames | — |
| SC-008 | post-release | — | — | — |
