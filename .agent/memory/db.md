# db
keywords: db, drizzle, migration, down.sql, schema, migrate, postgres
status: active
updated: 2026-11-27

## current

- Panel schema: `apps/api/src/db/schema.ts` (29 tables). `drizzle-orm` and `drizzle-kit` are pinned to 1.0.0-rc.6 and `@effect/sql-pg` to 4.1.7 in the root `package.json` (ADR-032).
- Connection: `PanelDbUrl` reads `SCALIA_DB_URL` as `Config.Redacted`; `PanelDbLive` in `apps/api/src/db/client.ts`. `apps/api/drizzle.config.ts` reads the same variable.
- Migrations are folders `apps/api/src/db/migrations/<timestamp>_<name>/` with `migration.sql`, `snapshot.json` and a hand-written `down.sql` (ADR-032).
- `apps/api/src/db/down.ts` reverts only the newest folder, running its `down.sql` in one transaction.
- `apps/api/test/migrations.test.ts` runs down then up, and only on a database whose name ends in `_test`.

## avoid

- Do not add a migration without its `down.sql`; `down.ts` and the test depend on it (ADR-032).
- Do not put the database URL in code or in the repo (ADR-032).
- Do not point the migrations test at a database whose name does not end in `_test`.
