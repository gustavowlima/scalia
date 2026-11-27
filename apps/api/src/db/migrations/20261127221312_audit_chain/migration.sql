CREATE TABLE "audit_chain" (
	"seq" bigserial PRIMARY KEY,
	"tenant" text NOT NULL,
	"hash" text NOT NULL UNIQUE,
	"prev_hash" text,
	"record" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX "audit_chain_tenant_seq" ON "audit_chain" ("tenant","seq");