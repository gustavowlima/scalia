-- Down for 20261128050000_acme_account_wrapped_dek. Drops the wrapped DEK column: the ACME account rows keep their sealed key,
-- but without the wrapped DEK they are refused again, so the down is only safe before any row was written under the new scheme.
-- Written by hand.
ALTER TABLE "acme_account" DROP COLUMN "wrapped_dek";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795842000000;
