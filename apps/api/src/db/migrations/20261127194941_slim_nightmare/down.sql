-- Down for 20261127194941_slim_nightmare. Removes the cpu_millicores and memory_mb columns from service,
-- then removes this migration's drizzle history row. Written by hand: drizzle-kit only generates the up direction (ADR-032).
ALTER TABLE "service" DROP COLUMN "cpu_millicores", DROP COLUMN "memory_mb";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795808981000;
