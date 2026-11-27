-- Down for 20261127221312_audit_chain. Drops the audit_chain table this migration creates,
-- then removes this migration's drizzle history row. Written by hand: drizzle-kit only generates the up direction (ADR-032).
DROP TABLE "audit_chain";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795817592000;
