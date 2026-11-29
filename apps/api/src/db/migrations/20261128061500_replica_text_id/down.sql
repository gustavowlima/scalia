-- Down for 20261128061500_replica_text_id. Reverts replica.id to uuid: it fails when a row holds a planned id
-- (`<releaseId>-<index>`), so the down is only safe while every replica id is a uuid. Written by hand.
ALTER TABLE "replica" ALTER COLUMN "id" SET DATA TYPE uuid USING "id"::uuid;
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795846500000;
