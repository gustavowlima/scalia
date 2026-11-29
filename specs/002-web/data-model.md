# Data model changes (spec 002-web)

Additive, reversible migrations in `apps/api/src/db/migrations`. Base entities: `specs/001-foundation-mvp/data-model.md`.

| Entity | Change | Validation | FR |
|---|---|---|---|
| Database | `backup_full_every` enum `6h \| 12h \| daily \| weekly`, default `daily`; `backup_full_at` time, default `03:00` | time only when daily/weekly | FR-027 |
| Database | `backup_expire_days` int, default 14 | 1..365 | FR-027 |
| Database | `tunnel_enabled` bool, default false | — | FR-056 |
| Database consumer | new table `database_consumer(database_id, service_id)` | same project | FR-027 (Connect tab) |
| Secret | `scope` gains `service` with `service_id` nullable FK | `service_id` required iff scope = service | FR-025 (D-4) |

Rollback: drop the added columns/table; secrets with scope `service` are refused by the down migration until moved (it fails loudly instead of deleting).

No new personal data: the browser keeps only the session cookie (spec §Personal Data).
