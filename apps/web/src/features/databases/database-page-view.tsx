import { IconDatabase } from "@tabler/icons-react";
import { useNavigate } from "@tanstack/react-router";
import type * as React from "react";
import { useState } from "react";
import {
  AppShell,
  Button,
  Callout,
  Dialog,
  DialogContent,
  ErrorNotice,
  GroupLabel,
  KeyValue,
  RoleAction,
  RowGroup,
  Status,
} from "@/components";
import { type DbRow, formatPoint, RPO_SECONDS } from "@/features/databases/db-model";
import { StorageUnreachable } from "@/features/databases/storage-unreachable";
import type { LinkTarget } from "@/lib/routes";
import { toUiError, type UiError } from "@/rpc/errors";

export type DatabasePageViewProps = {
  readonly crumbs: string;
  readonly db: DbRow;
  // The database's environment is a preview: it may run without backup storage (FR-050).
  readonly preview: boolean;
  readonly canManage: boolean;
  readonly restore: LinkTarget;
  // The drawer with the database settings; the container owns its open state and saving.
  readonly drawer: React.ReactNode;
  readonly error?: UiError | undefined;
  readonly onConfigure: () => void;
  readonly onDelete: () => Promise<void>;
};

// S13 Database (C-16: built from the drawer and restore frames; the page itself has no frame yet). Shows the backup age
// and the WAL lag against the 5 min recovery point target (FR-051). The password is never shown (C-13).
export function DatabasePageView(props: DatabasePageViewProps) {
  const { crumbs, db, preview, canManage, restore, drawer, onConfigure, onDelete } = props;
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const [failure, setFailure] = useState<UiError | undefined>(undefined);
  const lagOver = db.walLagS !== null && db.walLagS > RPO_SECONDS;
  const shownError = failure ?? props.error;

  return (
    <AppShell
      current="projects"
      crumbs={crumbs}
      title={`PostgreSQL ${db.version}`}
      width="wide"
      actions={
        <>
          <Button tone="secondary" size="sm" onClick={onConfigure}>
            Configure
          </Button>
          <RoleAction allowed={canManage} need="admin">
            <Button tone="secondary" size="sm" onClick={() => void navigate(restore)}>
              Restore
            </Button>
          </RoleAction>
        </>
      }
    >
      {shownError && <ErrorNotice error={shownError} />}
      <div className="flex items-center gap-3 px-1 text-small text-text-muted">
        <IconDatabase size={16} stroke={1.8} />
        Managed database · {db.sizeClass}
      </div>
      <GroupLabel>Backups and recovery</GroupLabel>
      <RowGroup>
        <KeyValue label="Status">
          <Status tone={db.status === "ready" ? "success" : "muted"}>{db.status}</Status>
        </KeyValue>
        <KeyValue label="Last backup">
          {preview && db.storageId === null
            ? "No backups in a preview environment"
            : formatPoint(db.lastBackupAt)}
        </KeyValue>
        <KeyValue label="Replication lag">
          {db.walLagS === null ? (
            "Not measured yet"
          ) : (
            <span className="inline-flex items-center gap-3">
              {db.walLagS} s{lagOver && <Status tone="warning">Behind the 5 min target</Status>}
            </span>
          )}
        </KeyValue>
      </RowGroup>
      <StorageUnreachable storage={db.backupStorage} />
      {lagOver && (
        <Callout tone="warning">
          The last recovery point is more than 5 minutes old. Restores still work, to the last point
          that was saved.
        </Callout>
      )}
      <GroupLabel>Danger zone</GroupLabel>
      <RowGroup>
        <div className="flex items-center justify-between gap-4 px-4 py-3">
          <span className="text-body text-text-2">Delete this database and its backups</span>
          <RoleAction allowed={canManage} need="admin">
            <Button tone="danger" size="xs" onClick={() => setConfirming(true)}>
              Delete database
            </Button>
          </RoleAction>
        </div>
      </RowGroup>

      {drawer}
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent
          title="Delete this database?"
          description="Its data and every backup are deleted. Services that use it stop connecting. This cannot be undone."
          actions={
            <>
              <Button tone="ghost" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
              <Button
                tone="danger"
                onClick={() => {
                  setConfirming(false);
                  setFailure(undefined);
                  onDelete().catch((cause: unknown) => setFailure(toUiError(cause)));
                }}
              >
                Yes, delete
              </Button>
            </>
          }
        />
      </Dialog>
    </AppShell>
  );
}
