-- Down for 20261128031500_device_code_request. Drops the device name and request time of CLI sign-in requests. Pending
-- requests lose the name shown on the approval page; the codes themselves keep working.
ALTER TABLE "device_code" DROP COLUMN "requested_at";
ALTER TABLE "device_code" DROP COLUMN "device_name";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795835700000;