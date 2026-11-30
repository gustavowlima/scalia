-- Down for 20261130180000_backup_facts. Drops the six backup facts columns of managed_database (specs/005-database-backup-reliability,
-- data-model.md). Written by hand, like the other down.sql files. last_backup_at and wal_lag_seconds stay: they existed before.
ALTER TABLE "managed_database" DROP COLUMN IF EXISTS "last_backup_type";
ALTER TABLE "managed_database" DROP COLUMN IF EXISTS "archive_failed_count";
ALTER TABLE "managed_database" DROP COLUMN IF EXISTS "last_archived_at";
ALTER TABLE "managed_database" DROP COLUMN IF EXISTS "facts_reported_at";
ALTER TABLE "managed_database" DROP COLUMN IF EXISTS "wal_gap_from";
ALTER TABLE "managed_database" DROP COLUMN IF EXISTS "wal_gap_to";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1796061600000;
