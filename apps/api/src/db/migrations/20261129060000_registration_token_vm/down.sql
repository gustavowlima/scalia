-- Down for 20261129060000_registration_token_vm. Drops the VM a registration token re-enrolls; such tokens become tokens for
-- a new VM. Written by hand, like the other down.sql files.
ALTER TABLE "registration_token" DROP COLUMN "vm_id";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795932000000;
