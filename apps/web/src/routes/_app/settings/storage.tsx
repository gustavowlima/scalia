import { createFileRoute } from "@tanstack/react-router";
import { BackupDestination } from "@/features/settings/backup-destination";
import { useOrgId } from "@/lib/scope";

// Backup destination (S12, FR-026). Storage lives inside Settings (decision C-09).
export const Route = createFileRoute("/_app/settings/storage")({
  component: StorageRoute,
});

function StorageRoute() {
  const orgId = useOrgId();
  if (orgId === undefined) {
    return <p className="py-10 text-center text-body text-text-muted">Loading…</p>;
  }
  return <BackupDestination orgId={orgId} />;
}
