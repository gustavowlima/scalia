CREATE TABLE "platform_certificate" (
	"host" text PRIMARY KEY NOT NULL,
	"cert_items" jsonb NOT NULL,
	"cert_wrapped_dek" jsonb NOT NULL,
	"version" integer NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
