-- Down for 20261128021610_acme_account. Drops the acme_account table, so the ACME account key is lost and a new one
-- is created on the next use. Written by hand, like the other down.sql files.
DROP TABLE "acme_account";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795832170000;
