-- Platform values of a replica (spec 003). Written by hand: drizzle-kit cannot generate here because an earlier snapshot
-- (20261128061500_replica_text_id/snapshot.json) is malformed. All columns are nullable with no default: existing rows stay
-- valid, and a null is refused by name at deploy (FR-006, FR-008). The network is not stored (FR-003).
ALTER TABLE "release" ADD COLUMN "image_repository" text;--> statement-breakpoint
ALTER TABLE "service" ADD COLUMN "command" jsonb, ADD COLUMN "run_user" integer, ADD COLUMN "pids_limit" integer;
