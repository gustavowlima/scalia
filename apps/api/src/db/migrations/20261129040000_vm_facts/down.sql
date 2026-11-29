-- Down for 20261129040000_vm_facts. Drops the versions and boot time the boot report records; the next report writes them again.
-- Written by hand, like the other down.sql files.
ALTER TABLE "vm" DROP COLUMN "versions";
ALTER TABLE "vm" DROP COLUMN "booted_at";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795924800000;
