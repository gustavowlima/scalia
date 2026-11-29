ALTER TABLE "vm" ADD COLUMN "versions" jsonb;--> statement-breakpoint
ALTER TABLE "vm" ADD COLUMN "booted_at" timestamp with time zone;
