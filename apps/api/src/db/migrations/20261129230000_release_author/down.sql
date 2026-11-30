-- Down for 20261129230000_release_author. Drops the author of a release (specs/web-closing, FR-006). Written by hand, like
-- the other down.sql files.
ALTER TABLE "release" DROP COLUMN IF EXISTS "created_by";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795993200000;
