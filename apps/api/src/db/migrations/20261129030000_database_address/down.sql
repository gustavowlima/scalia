-- Down for 20261129030000_database_address. Drops the database address column; a provisioned database keeps running on its VM,
-- but the panel no longer knows its address. Written by hand, like the other down.sql files.
ALTER TABLE "managed_database" DROP COLUMN "ip";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795921200000;
