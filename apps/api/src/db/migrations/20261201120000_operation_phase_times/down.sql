-- Down for 20261201120000_operation_phase_times. Drops the phase start times of operation (the web shows each deploy phase's duration).
ALTER TABLE "operation" DROP COLUMN IF EXISTS "phase_times";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1796126400000;
