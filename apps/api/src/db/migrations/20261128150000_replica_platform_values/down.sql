-- Down for 20261128150000_replica_platform_values. Drops the four platform columns; no other table reads them, so this is
-- safe at any point. Values recorded after the migration are lost; the audit trail keeps their history (FR-009). Written by hand.
ALTER TABLE "service" DROP COLUMN "command", DROP COLUMN "run_user", DROP COLUMN "pids_limit";
ALTER TABLE "release" DROP COLUMN "image_repository";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795878000000;
