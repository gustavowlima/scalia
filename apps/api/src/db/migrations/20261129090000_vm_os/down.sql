-- Down for 20261129090000_vm_os. Brings back the OS digest columns (empty: the digests were not kept) and drops the reported
-- operating system. Written by hand, like the other down.sql files.
ALTER TABLE "vm" ADD COLUMN "os_digest" text;
ALTER TABLE "vm" ADD COLUMN "expected_os_digest" text;
ALTER TABLE "vm" DROP COLUMN "os";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795942800000;
