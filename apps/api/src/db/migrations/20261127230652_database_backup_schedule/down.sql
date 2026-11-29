-- Down for 20261127230652_database_backup_schedule. Drops the database_consumer table and the backup schedule and
-- tunnel columns of managed_database; the chosen schedules are lost. Written by hand (ADR-032).
DROP TABLE "database_consumer";--> statement-breakpoint
ALTER TABLE "managed_database" DROP COLUMN "tunnel_enabled";--> statement-breakpoint
ALTER TABLE "managed_database" DROP COLUMN "backup_expire_days";--> statement-breakpoint
ALTER TABLE "managed_database" DROP COLUMN "backup_full_at";--> statement-breakpoint
ALTER TABLE "managed_database" DROP COLUMN "backup_full_every";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795820812000;
