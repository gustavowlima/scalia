ALTER TABLE "vm" ADD COLUMN "os" jsonb;--> statement-breakpoint
ALTER TABLE "vm" DROP COLUMN "os_digest";--> statement-breakpoint
ALTER TABLE "vm" DROP COLUMN "expected_os_digest";
