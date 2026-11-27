-- Down for 20261127223127_operation_completed_steps. Drops operation.completed_steps. Written by hand (ADR-032).
ALTER TABLE "operation" DROP COLUMN "completed_steps";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795818687000;
