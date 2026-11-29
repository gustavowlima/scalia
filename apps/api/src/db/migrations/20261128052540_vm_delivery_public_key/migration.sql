-- Adds the P-256 delivery key of a VM to its row. Nullable: VMs registered before this column have none, and the edge
-- source refuses such an edge with its fix (domains/edge-routes.ts). Written by hand; drizzle-kit generated the statement.
ALTER TABLE "vm" ADD COLUMN "delivery_public_key" text;
