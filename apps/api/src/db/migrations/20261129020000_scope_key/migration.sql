CREATE TABLE "scope_key" (
	"id" uuid PRIMARY KEY,
	"scope_type" text NOT NULL,
	"scope_id" text NOT NULL,
	"version" integer NOT NULL,
	"wrapped_dek" jsonb NOT NULL,
	"kek_version" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "scope_key_scope_version" ON "scope_key" ("scope_type","scope_id","version");