ALTER TABLE "domain" ADD COLUMN "cert_wrapped_dek" jsonb;--> statement-breakpoint
ALTER TABLE "domain" ADD COLUMN "cert_items" jsonb;