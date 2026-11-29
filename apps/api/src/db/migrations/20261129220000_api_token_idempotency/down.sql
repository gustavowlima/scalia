-- Down for 20261129220000_api_token_idempotency. Drops the idempotency key of API tokens. Written by hand, like the other
-- down.sql files.
ALTER TABLE "api_token" DROP CONSTRAINT IF EXISTS "api_token_idempotency_key_unique";
ALTER TABLE "api_token" DROP COLUMN IF EXISTS "idempotency_key";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795989600000;
