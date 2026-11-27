-- Down for 20261127201240_project_member_apikey. Drops the apikey and project_member tables this migration creates,
-- then removes this migration's drizzle history row. Written by hand: drizzle-kit only generates the up direction (ADR-032).
DROP TABLE "project_member";
DROP TABLE "apikey";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795810360000;
