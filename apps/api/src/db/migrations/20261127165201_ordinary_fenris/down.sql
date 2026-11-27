-- Down for 20261127165201_ordinary_fenris. Drops every table created by migration.sql, then removes its drizzle history row.
-- Written by hand: drizzle-kit only generates the up direction (ADR-032).
DROP TABLE IF EXISTS "api_token", "audit_event", "domain", "environment", "managed_database", "member", "operation", "organization", "project", "project_key", "registration_token", "release", "replica", "restore_job", "secret", "secret_version", "service", "storage_connection", "user", "vm";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795798321000;
