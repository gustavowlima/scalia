ALTER TABLE "service" ADD COLUMN "scope_type" text;--> statement-breakpoint
ALTER TABLE "service" ADD COLUMN "scope_id" uuid;--> statement-breakpoint
-- Hand-added: existing service rows all have an environment, so their scope is that environment's project.
UPDATE "service" SET "scope_type" = 'project', "scope_id" = "environment"."project_id" FROM "environment" WHERE "environment"."id" = "service"."env_id";--> statement-breakpoint
ALTER TABLE "service" ALTER COLUMN "scope_type" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "service" ALTER COLUMN "scope_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "release" ALTER COLUMN "secret_versions" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "release" ALTER COLUMN "config_snapshot" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "replica" ALTER COLUMN "release_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "replica" ALTER COLUMN "ip" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "replica" ALTER COLUMN "status" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "service" ALTER COLUMN "env_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "service" ALTER COLUMN "name" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "service" ALTER COLUMN "port" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "service" ALTER COLUMN "health_check" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "service" ALTER COLUMN "resource_class" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "service" ALTER COLUMN "replicas" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "vm" ALTER COLUMN "capabilities" DROP NOT NULL;