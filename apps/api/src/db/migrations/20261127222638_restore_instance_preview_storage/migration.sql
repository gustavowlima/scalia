ALTER TABLE "restore_job" ADD COLUMN "instance_id" uuid;--> statement-breakpoint
ALTER TABLE "restore_job" ADD COLUMN "completed" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "managed_database" ALTER COLUMN "storage_connection_id" DROP NOT NULL;