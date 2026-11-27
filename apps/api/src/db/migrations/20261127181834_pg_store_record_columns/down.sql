-- Down for 20261127181834_pg_store_record_columns. Reverts the column changes made by migration.sql, then removes its drizzle history row.
-- Written by hand: drizzle-kit only generates the up direction (ADR-032).
-- Fails, and rolls the whole transaction back, if a row written by the put methods has NULL in a column the older schema requires.
ALTER TABLE "service" ALTER COLUMN "replicas" SET NOT NULL, ALTER COLUMN "resource_class" SET NOT NULL, ALTER COLUMN "health_check" SET NOT NULL, ALTER COLUMN "port" SET NOT NULL, ALTER COLUMN "name" SET NOT NULL, ALTER COLUMN "env_id" SET NOT NULL;
ALTER TABLE "replica" ALTER COLUMN "status" SET NOT NULL, ALTER COLUMN "ip" SET NOT NULL, ALTER COLUMN "release_id" SET NOT NULL;
ALTER TABLE "release" ALTER COLUMN "config_snapshot" SET NOT NULL, ALTER COLUMN "secret_versions" SET NOT NULL;
ALTER TABLE "vm" ALTER COLUMN "capabilities" SET NOT NULL;
ALTER TABLE "service" DROP COLUMN "scope_id", DROP COLUMN "scope_type";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795803514000;
