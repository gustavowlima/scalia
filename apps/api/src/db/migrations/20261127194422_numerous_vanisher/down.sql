-- Down for 20261127194422_numerous_vanisher. Removes the roles column from registration_token,
-- then removes this migration's drizzle history row. Written by hand (ADR-032).
ALTER TABLE "registration_token" DROP COLUMN "roles";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795808662000;
