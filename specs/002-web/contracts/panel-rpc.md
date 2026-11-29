# PanelRpc additions (spec 002-web)

All additive to `packages/contracts/src/panel.ts` (FR-053). Every procedure uses the common errors (`Unauthenticated`, `NotFound`, `Forbidden`, `ValidationError`); a resource outside the caller's org/project answers `NotFound` (FR-047).

| Procedure | Payload | Success | Role | FR |
|---|---|---|---|---|
| `service.list` | `{ envId }` | `Service[]` with status and replica counts | member | FR-050 (G-01) |
| `domain.list` | `{ serviceId }` | `Domain[]` with state and TXT | member | FR-050 (G-02) |
| `database.list` | `{ envId }` | `Database[]` incl. `lastBackupAt`, `walLagS` | member | FR-050, FR-051 |
| `member.list` | `{ scope: org \| project, id }` | `Member[]` | member | FR-050 (G-04) |
| `person.findByEmail` | `{ email }` | `Person` | admin+ | FR-050 (G-04) |
| `apiToken.list` | `{ owner?: personId }` | `ApiTokenMeta[]` (never the secret) | self; others admin+ | FR-050 (G-05) |
| `operation.list` | `{ resourceId }` | `Operation[]` (active first) | member | FR-050 (G-06) |
| `restore.list` | `{ databaseId }` | `RestoreJob[]` | admin+ | FR-052 (G-07) |
| `vm.maintenanceExit` | `{ vmId }` | `Vm` | owner, admin | FR-051 (G-14) |
| `database.update` | `{ id, size?, backup?: { fullEvery, expireAfterDays }, tunnel?: boolean, consumers?: serviceId[] }` | `Database` | admin+ | FR-027, FR-056 |
| `database.recoveryWindow` | `{ id }` | `{ oldest, latest, lastFull }` | admin+ | FR-027 |
| `metrics.query` (extended) | adds `scope: "server"`, `range: 1h \| 24h \| 7d` | series CPU, memory, disk | owner, admin | FR-033, FR-054 |
| `org.summary` | `{}` | counts for Dashboard tiles, open alerts, recent deploys | member | FR-031, FR-054 |
| `audit.page` (new; `audit.query` unchanged for the CLI) | `{ orgId, cursor?, limit?, person?, resource?, outcome? }` | `{ events, cursor }` | admin+ | FR-032, FR-055 |
| `secret.*` (extended) | `scope` adds `service` | unchanged | per FR-045 | FR-025 (D-4) |
| `logs.query` (used as is) | last 1 h on open | lines | member | FR-023 (D-8) |

## Browser

- `POST /rpc`: requires session cookie, header `x-scalia-csrf: 1` and `Origin` equal to the panel origin on mutations; otherwise 403 and an audit denial (FR-004).
- `GET /rpc/ws`: WebSocket upgrade accepted only with a valid session cookie and matching `Origin` (FR-005). Carries `logs.tail` and `operation.watch`.
- `GET /*` (static SPA): `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'` (FR-006).
- Session cookie: `HttpOnly; Secure; SameSite=Strict` (FR-003), set by Better Auth config.
