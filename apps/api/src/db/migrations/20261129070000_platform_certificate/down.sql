-- Down for 20261129070000_platform_certificate. Drops the platform wildcard certificate; the panel issues it again at start.
-- Written by hand, like the other down.sql files.
DROP TABLE "platform_certificate";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795935600000;
