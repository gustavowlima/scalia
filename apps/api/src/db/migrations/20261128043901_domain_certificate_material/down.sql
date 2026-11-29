-- Down for 20261128043901_domain_certificate_material. Drops the sealed certificate columns of the domain table, so a
-- certificate stored under the new scheme is lost and the domain is renewed again on the next run. Written by hand.
ALTER TABLE "domain" DROP COLUMN "cert_items";
ALTER TABLE "domain" DROP COLUMN "cert_wrapped_dek";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1795840741000;
