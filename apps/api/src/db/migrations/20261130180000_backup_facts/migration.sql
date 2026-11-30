ALTER TABLE "managed_database" ADD COLUMN "last_backup_type" text;--> statement-breakpoint
ALTER TABLE "managed_database" ADD COLUMN "archive_failed_count" integer;--> statement-breakpoint
ALTER TABLE "managed_database" ADD COLUMN "last_archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "managed_database" ADD COLUMN "facts_reported_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "managed_database" ADD COLUMN "wal_gap_from" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "managed_database" ADD COLUMN "wal_gap_to" timestamp with time zone;
