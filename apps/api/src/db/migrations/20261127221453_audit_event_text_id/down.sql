-- Down for 20261127221453_audit_event_text_id. Puts audit_event.id back to uuid. It fails when a row holds a chain hash
-- (not a UUID): such rows must be removed first, by an operator, outside the application (FR-074). Written by hand (ADR-032).
ALTER TABLE "audit_event" ALTER COLUMN "id" SET DATA TYPE uuid USING "id"::uuid;
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795817693000;
