CREATE TABLE "registration_claim" (
	"token_hash" text PRIMARY KEY,
	"vm_id" uuid NOT NULL,
	"claimed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "registration_claim" ADD CONSTRAINT "registration_claim_token_hash_registration_token_hash_fkey" FOREIGN KEY ("token_hash") REFERENCES "registration_token"("hash");