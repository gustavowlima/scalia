-- Replica ids are the planned ids of a deploy, `<releaseId>-<index>` (rpc/handlers.ts replicaActions), which web-vm.ts and
-- web-logs.ts parse, so the column holds text, not a uuid. Written by hand. Existing rows are uuids, which cast back.
ALTER TABLE "replica" ALTER COLUMN "id" SET DATA TYPE text;
