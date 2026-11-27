CREATE TABLE "api_token" (
	"id" uuid PRIMARY KEY,
	"name" text NOT NULL,
	"hash" text NOT NULL UNIQUE,
	"scope_type" text NOT NULL,
	"scope_id" uuid NOT NULL,
	"role" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_event" (
	"id" uuid PRIMARY KEY,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"target" text NOT NULL,
	"result" text NOT NULL,
	"ip" text,
	"user_agent" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"prev_hash" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "domain" (
	"id" uuid PRIMARY KEY,
	"service_id" uuid NOT NULL,
	"host" text NOT NULL UNIQUE,
	"kind" text NOT NULL,
	"verification_token" text NOT NULL,
	"verified_at" timestamp with time zone,
	"cert_expires_at" timestamp with time zone,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "environment" (
	"id" uuid PRIMARY KEY,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"subnet_alloc" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "managed_database" (
	"id" uuid PRIMARY KEY,
	"env_id" uuid NOT NULL,
	"version" text NOT NULL,
	"size_class" text NOT NULL,
	"storage_connection_id" uuid NOT NULL,
	"vm_id" uuid,
	"status" text NOT NULL,
	"last_backup_at" timestamp with time zone,
	"wal_lag_seconds" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "member" (
	"id" uuid PRIMARY KEY,
	"user_id" uuid NOT NULL,
	"scope_type" text NOT NULL,
	"scope_id" uuid NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "operation" (
	"id" uuid PRIMARY KEY,
	"kind" text NOT NULL,
	"target_id" uuid NOT NULL,
	"phase" text NOT NULL,
	"step" integer DEFAULT 0 NOT NULL,
	"idempotency_key" text NOT NULL UNIQUE,
	"deadline" timestamp with time zone,
	"error" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "organization" (
	"id" uuid PRIMARY KEY,
	"name" text NOT NULL,
	"slug" text NOT NULL UNIQUE,
	"signing_public_keys" jsonb DEFAULT '[]' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "project" (
	"id" uuid PRIMARY KEY,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "project_key" (
	"id" uuid PRIMARY KEY,
	"project_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"wrapped_dek" text NOT NULL,
	"kek_version" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "registration_token" (
	"id" uuid PRIMARY KEY,
	"org_id" uuid NOT NULL,
	"hash" text NOT NULL UNIQUE,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "release" (
	"id" uuid PRIMARY KEY,
	"service_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"image_digest" text NOT NULL,
	"secret_versions" jsonb NOT NULL,
	"config_snapshot" jsonb NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "replica" (
	"id" uuid PRIMARY KEY,
	"release_id" uuid NOT NULL,
	"vm_id" uuid NOT NULL,
	"ip" text NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "restore_job" (
	"id" uuid PRIMARY KEY,
	"database_id" uuid NOT NULL,
	"point_in_time" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "secret" (
	"id" uuid PRIMARY KEY,
	"scope_type" text NOT NULL,
	"scope_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "secret_version" (
	"id" uuid PRIMARY KEY,
	"secret_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"ciphertext" text NOT NULL,
	"nonce" text NOT NULL,
	"dek_version" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "service" (
	"id" uuid PRIMARY KEY,
	"env_id" uuid NOT NULL,
	"name" text NOT NULL,
	"port" integer NOT NULL,
	"health_check" jsonb NOT NULL,
	"resource_class" text NOT NULL,
	"replicas" integer NOT NULL,
	"isolation" text DEFAULT 'sandbox' NOT NULL,
	"exposed" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "storage_connection" (
	"id" uuid PRIMARY KEY,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"endpoint" text NOT NULL,
	"bucket" text NOT NULL,
	"region" text NOT NULL,
	"prefix" text NOT NULL,
	"credential_secret_id" uuid,
	"object_lock" boolean NOT NULL,
	"last_validated_at" timestamp with time zone,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" uuid PRIMARY KEY,
	"email" text NOT NULL UNIQUE,
	"name" text NOT NULL,
	"oidc_subject" text NOT NULL UNIQUE,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vm" (
	"id" uuid PRIMARY KEY,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"roles" jsonb NOT NULL,
	"capabilities" jsonb NOT NULL,
	"wg_ip" text,
	"replica_block" text,
	"os_digest" text,
	"expected_os_digest" text,
	"state" text NOT NULL,
	"last_seen_at" timestamp with time zone,
	"cert_serial" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "environment_project_name" ON "environment" ("project_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "member_scope_user" ON "member" ("scope_type","scope_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_org_slug" ON "project" ("org_id","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "project_key_project_version" ON "project_key" ("project_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "release_service_number" ON "release" ("service_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "secret_scope_name" ON "secret" ("scope_type","scope_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "secret_version_secret_version" ON "secret_version" ("secret_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "service_env_name" ON "service" ("env_id","name");--> statement-breakpoint
ALTER TABLE "domain" ADD CONSTRAINT "domain_service_id_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "service"("id");--> statement-breakpoint
ALTER TABLE "environment" ADD CONSTRAINT "environment_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id");--> statement-breakpoint
ALTER TABLE "managed_database" ADD CONSTRAINT "managed_database_env_id_environment_id_fkey" FOREIGN KEY ("env_id") REFERENCES "environment"("id");--> statement-breakpoint
ALTER TABLE "managed_database" ADD CONSTRAINT "managed_database_Q3Mw4PbRMTbr_fkey" FOREIGN KEY ("storage_connection_id") REFERENCES "storage_connection"("id");--> statement-breakpoint
ALTER TABLE "managed_database" ADD CONSTRAINT "managed_database_vm_id_vm_id_fkey" FOREIGN KEY ("vm_id") REFERENCES "vm"("id");--> statement-breakpoint
ALTER TABLE "member" ADD CONSTRAINT "member_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id");--> statement-breakpoint
ALTER TABLE "project" ADD CONSTRAINT "project_org_id_organization_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organization"("id");--> statement-breakpoint
ALTER TABLE "project_key" ADD CONSTRAINT "project_key_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id");--> statement-breakpoint
ALTER TABLE "registration_token" ADD CONSTRAINT "registration_token_org_id_organization_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organization"("id");--> statement-breakpoint
ALTER TABLE "release" ADD CONSTRAINT "release_service_id_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "service"("id");--> statement-breakpoint
ALTER TABLE "replica" ADD CONSTRAINT "replica_release_id_release_id_fkey" FOREIGN KEY ("release_id") REFERENCES "release"("id");--> statement-breakpoint
ALTER TABLE "replica" ADD CONSTRAINT "replica_vm_id_vm_id_fkey" FOREIGN KEY ("vm_id") REFERENCES "vm"("id");--> statement-breakpoint
ALTER TABLE "restore_job" ADD CONSTRAINT "restore_job_database_id_managed_database_id_fkey" FOREIGN KEY ("database_id") REFERENCES "managed_database"("id");--> statement-breakpoint
ALTER TABLE "secret_version" ADD CONSTRAINT "secret_version_secret_id_secret_id_fkey" FOREIGN KEY ("secret_id") REFERENCES "secret"("id");--> statement-breakpoint
ALTER TABLE "service" ADD CONSTRAINT "service_env_id_environment_id_fkey" FOREIGN KEY ("env_id") REFERENCES "environment"("id");--> statement-breakpoint
ALTER TABLE "storage_connection" ADD CONSTRAINT "storage_connection_org_id_organization_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organization"("id");--> statement-breakpoint
ALTER TABLE "storage_connection" ADD CONSTRAINT "storage_connection_credential_secret_id_secret_id_fkey" FOREIGN KEY ("credential_secret_id") REFERENCES "secret"("id");--> statement-breakpoint
ALTER TABLE "vm" ADD CONSTRAINT "vm_org_id_organization_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organization"("id");