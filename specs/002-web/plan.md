# Implementation Plan: Painel web da Scalia (fase 1)

**Branch**: `feat/foundation-mvp` | **Date**: 2026-11-27 | **Spec**: [spec.md](spec.md)
**Design**: [DESIGN.md](../../DESIGN.md) and Doop canvas `tAq7hTzYlC` (frame ids in spec §Interfaces)

## Summary

New `apps/web`: a static SPA (ADR-017) served on the API origin, talking to `PanelRpc` with the session cookie (D-7). The API gains the browser security layer (CSRF header, `Origin` check, CSP, WebSocket handshake) and the additive procedures of FR-050 to FR-056. Screens are built from the Doop components, ported once into `apps/web/src/ui`.

## Technical Context

**Language/Version**: TypeScript 7.0.2, Bun workspace
**Primary Dependencies**: react 19.3.1 + react-dom 19.3.1 with babel-plugin-react-compiler 1.0.0; @tanstack/react-router 1.170.46 + @tanstack/router-plugin 1.169.0; vite 8.4.0 + @vitejs/plugin-react 6.3.0; tailwindcss 4.3.5 + @tailwindcss/vite 4.3.5; shadcn/ui (radix-ui 1.8.1, cva 0.7.1, tailwind-merge 3.7.1, clsx 2.1.1, @tabler/icons-react 3.53.0); effect 4.1.7 (`effect/rpc`, `effect/http`); @tanstack/react-query (D-PL-2)
**Storage**: none in the browser besides the session cookie (FR-003). Server side: existing Postgres; additive fields in [data-model.md](data-model.md)
**Testing**: `bun test` + happy-dom 21.0.4 + @testing-library/react 16.3.3 for components and screen states (SC-002); @playwright/test 1.65.1 + @axe-core/playwright 4.14.1 for end-to-end, storage/URL inspection (SC-003) and WCAG (SC-006)
**Target Platform**: evergreen desktop browsers, 1200 px layout
**Project Type**: web SPA + additive API changes
**Performance Goals**: SC-005 (1,000 log lines/s, input < 100 ms) via a virtualized log list
**Constraints**: RNF-07 (FR-001..FR-008), CSP without `unsafe-inline`/`unsafe-eval` for script (Tailwind emits a static CSS file, so style needs no inline either)
**Scale/Scope**: 18 phase-1 screens + Dashboard, Activity, server detail, new-project flow, service and database drawers

## Constitution Check

`.specify/memory/constitution.md` is still the unfilled template, so there are no principles to gate on. Project rules from AGENTS.md apply instead: `@/` imports, no `../`, no import extensions, `bun run typecheck`, `bunx biome ci .`, `bun test` and `beyond ai check` clean before done. No violations.

## Decisions

- **D-PL-1 RPC client**: `RpcClient.layerProtocolHttp` at `/rpc` over `FetchHttpClient` with `RequestInit` `credentials: "same-origin"`; the anti-CSRF header is added to every request with `HttpClient.mapRequest`. Streams (`logs.tail`, `operation.watch`) use a second RPC route over WebSocket at `/rpc/ws` (D-7), whose upgrade checks cookie and `Origin` (FR-005). Source: Context7 `/effect-ts/effect` (RpcClient v4 migration notes, FetchHttpClient.RequestInit).
- **D-PL-2 Server-state cache** (left open by ADR-017): TanStack Query wrapping the RPC client calls; streams write into the query cache. Chosen over effect-atom because its React bindings for effect 4 are not settled, and Query gives refetch-on-focus and retry without extra code.
- **D-PL-3 CSRF**: double-submit is not needed because the cookie is `SameSite=Strict`; the server requires a fixed header `x-scalia-csrf: 1` plus `Origin` equal to the panel origin on every non-GET RPC request (FR-004). Denials go to the audit sink.
- **D-PL-4 Serving**: in production the API serves the built `apps/web/dist` with the CSP header (FR-006); in development Vite proxies `/rpc`, `/rpc/ws` and `/api/auth` to the API (spec Assumptions).
- **D-PL-5 UI components**: shadcn/ui (CLI 4.23.1) on Tailwind 4 as the base: components are copied into `apps/web/src/components/ui` (Radix primitives via `radix-ui` 1.8.1, `class-variance-authority` 0.7.1, `tailwind-merge` 3.7.1, `clsx` 2.1.1). The shadcn CSS variables are mapped to the Doop tokens in `src/styles/tokens.css`, and each primitive is restyled to match the Doop component (sizes, radii, states). Product pieces from the canvas (AppShell, FlowShell, StatTile, ProjectRow, VarRow, SettingRow, …) are composed from those primitives in `src/components/`. Screens import only from `@/components`, never raw Radix or ad-hoc styles. Icons: `@tabler/icons-react` 3.53.0 (stroke 1.8 at 16 px, as in the prototype); shadcn's default lucide imports are replaced by Tabler.
- **D-PL-6 Charts**: inline SVG area charts (server Overview, Metrics), no chart library, as in the prototype.
- **D-PL-7 Logo**: `apps/web/public/logo.svg` copied from the Doop asset `YLgAgtJ8sf.svg`; favicon from the same mark on the blue tile.

## Interfaces

| Kind | Name / route | Frame or contract | Auth (who may use it) | FRs |
|---|---|---|---|---|
| screen | `/login`, `/login/2fa` | fNIw4o2y8E, BBxouYU6Yn | anyone | FR-001, FR-002, FR-020 |
| screen | `/device` | wO8evkPsg9, l8AkXtfuOC | signed in with 2FA | FR-020 |
| screen | `/account/security` | 20G5Q_qH6H | self | FR-020 |
| screen | `/` Dashboard | 9xI28jo4cm | member | FR-031 |
| screen | `/projects`, `/projects/new` (Source, Configure, Deploy) | rbThO1EwAd, ycCRvkYbLU, 2_J8pl16xB, Qvn4Z-Aqvh, NFmEAAoTrP, WCBu52Sjth | list: member; create: admin+ | FR-021, FR-035, FR-040 |
| screen | service drawer (tabs) | F9fFGuOcQr, p7smpDe3li, ybsa8HxBy_, OSh9WXG0xW, DG5Q9zW_ZQ | deployer+ | FR-022, FR-025, FR-041 |
| screen | database drawer (Database, Backups, Connect, Scale) | cA89TYJmXY, _Tjnkfi9hz, WWL8iMTcPp, nxHkrtu4FD | admin+ | FR-027, FR-046, FR-056 |
| screen | `/p/:project` overview, envs, secrets, settings | voQ3RaajeS, UBly-SXe-X, xeCif_oXRw | member; writes per FR-040..FR-045 | FR-021, FR-025 |
| screen | `/p/:project/e/:env` services, databases, restore | EPtAtaYZsd, mjDSueiRFU, wONGdO0nMi, DAatSGmFqG | member; restore admin+ | FR-022, FR-027, FR-044 |
| screen | `/p/:project/e/:env/s/:service` overview, releases, logs, metrics, domains | b_fFtJRYne, f66DDNgxkW, heq5DawJqO, ZBI7jhSkUT, 0lD-cnfdC6 | member; deploy deployer+ | FR-022..FR-024 |
| screen | `/servers`, `/servers/:id` (Overview, Services) | t0ENjf1uvs, _iGzI9Ho-S, RNa8cYeYcG, 9MrOHcyenO | owner, admin | FR-028, FR-033 |
| screen | `/activity` | 2I_6s9xt-y | admin+ | FR-032 |
| screen | `/settings/*` members, tokens, backup destination | zvQC87tn6u, GJo0-CUOoh, pXPNroGiXb | FR-042, FR-043, FR-046 | FR-026, FR-029, FR-030 |
| API | `PanelRpc` additions | [contracts/panel-rpc.md](contracts/panel-rpc.md) | per procedure | FR-050..FR-056 |
| API | `/rpc` browser guard, `/rpc/ws`, CSP on `/` | [contracts/panel-rpc.md](contracts/panel-rpc.md) §Browser | session cookie | FR-003..FR-006 |

## Modules

| Module | Reuse / new | Path | Notes |
|---|---|---|---|
| RPC contract | reuse + additive | `packages/contracts/src/panel.ts` | add procedures from contracts/panel-rpc.md; v1 stays valid (FR-053) |
| RPC handlers and store | reuse + additive | `apps/api/src/rpc/handlers.ts`, `store.ts`, `pg-store.ts` | list procedures read existing tables |
| Audit query | reuse | `apps/api/src/audit/query.ts` | `audit.query` already exists; add paging (FR-055) |
| Metrics | reuse | `metrics.query` | add `scope: "server"` series (FR-054) |
| Browser guard | new | `apps/api/src/http/browser-guard.ts` | CSRF header + `Origin` middleware, CSP header, static file route (D-PL-3, D-PL-4) |
| WebSocket RPC | new | `apps/api/src/server.ts` (route) | `/rpc/ws` with handshake check (FR-005) |
| Web app shell | new | `apps/web/src/main.tsx`, `src/routes/*` | TanStack Router file routes; auth guard redirects to `/login?next=` (FR-001) |
| RPC client | new | `apps/web/src/rpc/client.ts` | D-PL-1, D-PL-2; typed errors mapped to cause + fix (FR-010, FR-011) |
| UI kit | new | `apps/web/src/components/ui/*`, `apps/web/src/components/*` | D-PL-5 shadcn base + Doop design; disabled action shows missing role (FR-016) |
| Log viewer | new | `apps/web/src/features/logs/*` | virtualized, drops old lines with notice (SC-005) |
| CLI tunnel | new | `apps/cli` `db tunnel` | FR-056; WireGuard-internal address via API |

## Project Structure

```text
apps/web/
├── index.html
├── vite.config.ts          # react + compiler, tanstack router plugin, tailwind, dev proxy
├── tsconfig.json           # paths: "@/*" -> "./src/*"
├── public/logo.svg
├── src/
│   ├── main.tsx
│   ├── routes/             # file routes (generated tree is *.gen.ts, biome-ignored)
│   ├── rpc/                # client, error mapping, query keys
│   ├── styles/             # tokens.css (Doop tokens → shadcn variables), app.css
│   ├── components/ui/      # shadcn primitives restyled to the Doop system
│   ├── components/         # product components composed from ui/ (AppShell, Drawer, StatTile, …)
│   └── features/           # projects, services, databases, servers, logs, activity, settings
└── test/                   # bun test (happy-dom) + e2e/ (playwright)
```

Root `package.json` `typecheck` script gains `tsc -p apps/web`.

## Risks

- Effect RPC WebSocket protocol in the browser is new to this repo; spike it first (one stream, one reconnect) before building logs.
- The API has no CSRF/Origin/CSP code today: the guard must land before any web screen ships, or FR-004/FR-006 tests fail.
