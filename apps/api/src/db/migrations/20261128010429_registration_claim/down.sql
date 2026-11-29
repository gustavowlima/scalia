-- Down for 20261128010429_registration_claim. Drops the registration_claim table and its single-use claims, so a
-- token that was used before the drop can be used again. Written by hand, like the other down.sql files.
DROP TABLE "registration_claim";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795827869000;
