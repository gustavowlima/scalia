import type { BackupSchedule } from "@scalia/contracts";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import {
  Button,
  Drawer,
  DrawerContent,
  ErrorNotice,
  RoleAction,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components";
import {
  type BackupFrequency,
  type DbRow,
  DEFAULT_BACKUP,
  expiryError,
  type RecoveryState,
} from "@/features/databases/db-model";
import {
  BackupsTab,
  ConnectTab,
  DatabaseTab,
  ScaleTab,
} from "@/features/databases/drawer/drawer-tabs";
import type { ProjectService } from "@/lib/project-services";
import { routes } from "@/lib/routes";
import { toUiError, type UiError } from "@/rpc/errors";

// consumers is sent only when the set of linked services changed (database.update, FR-027).
export type DatabaseSaveInput = {
  readonly backup: typeof BackupSchedule.Type;
  readonly tunnel: boolean;
  readonly consumers?: ReadonlyArray<string>;
};

export type DatabaseDrawerProps = {
  readonly db: DbRow;
  // The database's environment is a preview: it may run without backup storage (FR-050).
  readonly preview: boolean;
  readonly recovery: RecoveryState;
  readonly services: ReadonlyArray<ProjectService>;
  readonly canManage: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSave: (input: DatabaseSaveInput) => Promise<void>;
};

// S13 database drawer (cA89TYJmXY, _Tjnkfi9hz, WWL8iMTcPp, nxHkrtu4FD). Save sends the backup schedule, the tunnel and,
// when changed, the linked services. The size is not sent: resizing is not built (D-DB1).
export function DatabaseDrawer({
  db,
  preview,
  recovery,
  services,
  canManage,
  open,
  onOpenChange,
  onSave,
}: DatabaseDrawerProps) {
  const initial = db.backup ?? DEFAULT_BACKUP;
  const savedTunnel = db.tunnel ?? false;
  const [tab, setTab] = useState("database");
  const [frequency, setFrequency] = useState<BackupFrequency>(initial.fullEvery);
  const [days, setDays] = useState(String(initial.expireAfterDays));
  const [tunnel, setTunnel] = useState(savedTunnel);
  const savedConsumers = db.consumers ?? [];
  const [consumers, setConsumers] = useState<ReadonlyArray<string>>(savedConsumers);
  const [daysError, setDaysError] = useState<string | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<UiError | undefined>(undefined);

  const backupsDirty = frequency !== initial.fullEvery || days !== String(initial.expireAfterDays);
  const consumersDirty =
    consumers.length !== savedConsumers.length ||
    consumers.some((id) => !savedConsumers.includes(id));
  const connectDirty = tunnel !== savedTunnel || consumersDirty;

  const save = async () => {
    const problem = expiryError(days);
    setDaysError(problem);
    if (problem !== undefined) {
      // The refused field is on the Backups tab: bring it into view.
      setTab("backups");
      return;
    }
    setError(undefined);
    setPending(true);
    try {
      await onSave({
        backup: { fullEvery: frequency, expireAfterDays: Number(days) },
        tunnel,
        ...(consumersDirty ? { consumers } : {}),
      });
      onOpenChange(false);
    } catch (cause) {
      setError(toUiError(cause));
    } finally {
      setPending(false);
    }
  };

  return (
    <Tabs value={tab} onValueChange={setTab}>
      <Drawer open={open} onOpenChange={onOpenChange}>
        <DrawerContent
          title="Database"
          sub={`PostgreSQL ${db.version}`}
          tabs={
            <TabsList aria-label="Database settings">
              <TabsTrigger value="database">Database</TabsTrigger>
              <TabsTrigger value="backups" pending={backupsDirty || daysError !== undefined}>
                Backups
              </TabsTrigger>
              <TabsTrigger value="connect" pending={connectDirty}>
                Connect
              </TabsTrigger>
              <TabsTrigger value="scale">Scale</TabsTrigger>
            </TabsList>
          }
          footer={
            <>
              <Button tone="ghost" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <RoleAction allowed={canManage} need="admin">
                <Button tone="primary" disabled={pending} onClick={() => void save()}>
                  Save
                </Button>
              </RoleAction>
            </>
          }
        >
          {error && (
            <div className="flex flex-col gap-2">
              <ErrorNotice error={error} />
              {error.tag === "StorageRequired" && (
                <Link
                  {...routes.settingsStorage}
                  className="text-small text-primary-text underline"
                >
                  Open backup storage
                </Link>
              )}
            </div>
          )}
          <TabsContent value="database" className="flex flex-col gap-4">
            <DatabaseTab db={db} />
          </TabsContent>
          <TabsContent value="backups" className="flex flex-col gap-4">
            <BackupsTab
              frequency={frequency}
              onFrequency={setFrequency}
              days={days}
              onDays={(value) => {
                setDays(value);
                setDaysError(undefined);
              }}
              daysError={daysError}
              recovery={recovery}
              storageId={db.storageId}
              storage={db.backupStorage}
              preview={preview}
            />
          </TabsContent>
          <TabsContent value="connect" className="flex flex-col gap-4">
            <ConnectTab
              tunnel={tunnel}
              onTunnel={setTunnel}
              services={services}
              consumers={consumers}
              onConsumers={setConsumers}
              disabled={!canManage}
            />
          </TabsContent>
          <TabsContent value="scale" className="flex flex-col gap-4">
            <ScaleTab db={db} />
          </TabsContent>
        </DrawerContent>
      </Drawer>
    </Tabs>
  );
}
