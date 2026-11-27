-- Down for 20261127222638_restore_instance_preview_storage. Restores the NOT NULL on managed_database.storage_connection_id and drops the restore_job
-- columns this migration adds. It fails while a preview database without storage exists: remove those rows first,
-- outside the application. Written by hand (ADR-032).
ALTER TABLE "restore_job" DROP COLUMN "completed";--> statement-breakpoint
ALTER TABLE "restore_job" DROP COLUMN "instance_id";--> statement-breakpoint
ALTER TABLE "managed_database" ALTER COLUMN "storage_connection_id" SET NOT NULL;
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795818398000;
