-- Down for 20261129050000_vm_mesh. Drops the VMs' WireGuard keys and endpoints; the mesh is not configured until the VMs
-- register again. Written by hand, like the other down.sql files.
ALTER TABLE "vm" DROP COLUMN "wg_public_key";
ALTER TABLE "vm" DROP COLUMN "wg_endpoint";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795928400000;
