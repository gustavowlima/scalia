-- Down for 20261128021309_api_token_owner. Drops the owner column of api_token. Tokens keep working; the owner is lost,
-- so apiToken.list returns no owner for them. Written by hand, like the other down.sql files.
ALTER TABLE "api_token" DROP COLUMN "owner_user_id";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795831989000;
