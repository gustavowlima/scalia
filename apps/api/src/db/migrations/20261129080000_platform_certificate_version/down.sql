-- Down for 20261129080000_platform_certificate_version. Back to integer: a stored millisecond version does not fit, so the
-- wildcard row is dropped first; the panel issues it again at start. Written by hand, like the other down.sql files.
DELETE FROM "platform_certificate";
ALTER TABLE "platform_certificate" ALTER COLUMN "version" TYPE integer;
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795939200000;
