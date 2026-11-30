import { Link } from "@tanstack/react-router";
import { Callout } from "@/components";
import type { DbRow } from "@/features/databases/db-model";
import { routes } from "@/lib/routes";

// S13 "storage unreachable": the last test of the database's backup storage failed, so backups to it are failing
// (database.list backupStorage). Cause, fix and the way to storage settings; nothing when the storage is reachable.
export function StorageUnreachable({ storage }: { storage: DbRow["backupStorage"] }) {
  if (storage === undefined || storage.reachable) return null;
  const when =
    storage.lastTested === null ? "" : ` on ${new Date(storage.lastTested).toLocaleString()}`;
  return (
    <Callout tone="danger">
      Backups are failing: the last test of the storage “{storage.name}”{when} could not reach it.
      Check its endpoint, credentials and network, then test it again.{" "}
      <Link {...routes.settingsStorage} className="text-primary-text underline">
        Open backup storage
      </Link>
    </Callout>
  );
}
