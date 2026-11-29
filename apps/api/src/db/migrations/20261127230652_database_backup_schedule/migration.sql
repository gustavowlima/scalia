CREATE TABLE "database_consumer" (
	"database_id" uuid NOT NULL,
	"service_id" uuid NOT NULL
);
--> statement-breakpoint
ALTER TABLE "managed_database" ADD COLUMN "backup_full_every" text DEFAULT 'daily' NOT NULL;--> statement-breakpoint
ALTER TABLE "managed_database" ADD COLUMN "backup_full_at" text DEFAULT '03:00' NOT NULL;--> statement-breakpoint
ALTER TABLE "managed_database" ADD COLUMN "backup_expire_days" integer DEFAULT 14 NOT NULL;--> statement-breakpoint
ALTER TABLE "managed_database" ADD COLUMN "tunnel_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "database_consumer_pair" ON "database_consumer" ("database_id","service_id");--> statement-breakpoint
ALTER TABLE "database_consumer" ADD CONSTRAINT "database_consumer_database_id_managed_database_id_fkey" FOREIGN KEY ("database_id") REFERENCES "managed_database"("id");--> statement-breakpoint
ALTER TABLE "database_consumer" ADD CONSTRAINT "database_consumer_service_id_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "service"("id");