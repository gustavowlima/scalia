ALTER TABLE "api_token" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "api_token" ADD CONSTRAINT "api_token_idempotency_key_unique" UNIQUE("idempotency_key");
