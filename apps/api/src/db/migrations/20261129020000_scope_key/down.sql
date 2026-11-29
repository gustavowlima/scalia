-- Down for 20261129020000_scope_key. Drops the scope_key table. Every secret sealed with a scope key can no longer be opened after this,
-- so run it only on a panel with no secrets or after exporting them. Written by hand, like the other down.sql files.
DROP TABLE "scope_key";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795917600000;