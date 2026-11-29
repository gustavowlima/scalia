-- Adds the DEK wrapped under the KEK to the ACME account row. Nullable: existing rows have no wrapped DEK, and the
-- account key loader refuses them (acme-account.ts refuseUnwrapped) instead of guessing. Written by hand.
ALTER TABLE "acme_account" ADD COLUMN "wrapped_dek" jsonb;
