-- Down for 20261128052540_vm_delivery_public_key. Drops the delivery key column: the keys recorded so far are lost, so the
-- down is only safe before a VM registers under the new scheme. Written by hand.
ALTER TABLE "vm" DROP COLUMN "delivery_public_key";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795843540000;
