import type { DatabaseCreateRequest, Environment, Project } from "@scalia/contracts";
import { IconDatabase } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import {
  Button,
  Dialog,
  DialogContent,
  EmptyState,
  ErrorNotice,
  GroupLabel,
  ListRow,
  RowGroup,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Status,
} from "@/components";
import { choiceOf } from "@/lib/choice";
import { routes } from "@/lib/routes";
import type { Panel } from "@/rpc/client";
import { toUiError, type UiError } from "@/rpc/errors";
import { rpcMutation, rpcQuery } from "@/rpc/query";

// FR-027: the databases of one environment, each a link to its page, and a way to create one. A database outside preview needs
// a validated storage connection for its backups; the panel refuses it otherwise, with the cause and fix shown in the dialog.
const SIZES = ["nano", "micro", "small", "medium", "large"] as const;
const NO_STORAGE = "none";

export function EnvDatabases({
  project,
  env,
}: {
  project: typeof Project.Type;
  env: typeof Environment.Type;
}) {
  const [creating, setCreating] = useState(false);
  const databases = useQuery(
    rpcQuery(["database.list", env.id], (panel: Panel) =>
      panel["database.list"]({ envId: env.id }),
    ),
  );
  if (databases.isError) return <ErrorNotice error={toUiError(databases.error)} />;
  return (
    <>
      <DatabasesList
        databases={databases.data}
        linkOf={(databaseId) =>
          routes.database({ project: project.slug, env: env.name, databaseId })
        }
        onNew={() => setCreating(true)}
      />
      {creating && (
        <NewDatabaseDialog
          orgId={project.orgId}
          envId={env.id}
          onClose={() => setCreating(false)}
        />
      )}
    </>
  );
}

type DatabaseRow = {
  readonly id: string;
  readonly name?: string;
  readonly version: string;
  readonly sizeClass: string;
  readonly status: string;
};

// The list itself: loading (undefined), empty, or one row per database linking to its page.
export function DatabasesList({
  databases,
  linkOf,
  onNew,
}: {
  databases: ReadonlyArray<DatabaseRow> | undefined;
  linkOf: (databaseId: string) => ReturnType<typeof routes.database>;
  onNew: () => void;
}) {
  return (
    <div className="flex w-full flex-col gap-2.5">
      <div className="flex items-center justify-between">
        <GroupLabel>Databases · {databases?.length ?? 0}</GroupLabel>
        <Button tone="secondary" size="sm" onClick={onNew}>
          New database
        </Button>
      </div>
      {databases === undefined ? (
        <p className="py-6 text-center text-body text-text-muted">Loading…</p>
      ) : databases.length === 0 ? (
        <EmptyState
          icon={<IconDatabase size={20} stroke={1.8} />}
          title="No databases yet"
          hint="A managed Postgres with point-in-time backups to your storage."
        />
      ) : (
        <RowGroup>
          {databases.map((db) => (
            <Link key={db.id} {...linkOf(db.id)} className="no-underline">
              <ListRow
                lead={<IconDatabase size={18} stroke={1.8} />}
                title={db.name ?? db.id}
                desc={`Postgres ${db.version} · ${db.sizeClass}`}
                trailing={
                  <Status
                    tone={
                      db.status === "ready"
                        ? "success"
                        : db.status === "failed"
                          ? "danger"
                          : "muted"
                    }
                  >
                    {db.status}
                  </Status>
                }
              />
            </Link>
          ))}
        </RowGroup>
      )}
    </div>
  );
}

function NewDatabaseDialog({
  orgId,
  envId,
  onClose,
}: {
  orgId: string;
  envId: string;
  onClose: () => void;
}) {
  const [idempotencyKey] = useState(() => globalThis.crypto.randomUUID());
  const [size, setSize] = useState<(typeof SIZES)[number]>("small");
  const [storage, setStorage] = useState<string>(NO_STORAGE);
  const [error, setError] = useState<UiError | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const storages = useQuery(
    rpcQuery(["storage.list", orgId], (panel: Panel) => panel["storage.list"]({ orgId })),
  );
  const create = rpcMutation(
    (panel: Panel, input: DatabaseCreateRequest) => panel["database.create"](input),
    [["database.list", envId]],
  );
  const submit = async () => {
    setError(undefined);
    setPending(true);
    try {
      await create({
        envId,
        version: "18",
        sizeClass: size,
        ...(storage === NO_STORAGE ? {} : { storageId: storage }),
        idempotencyKey,
      });
      onClose();
    } catch (cause) {
      setError(toUiError(cause));
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title="New database"
        description="Postgres 18. Backups go to the storage you pick, encrypted before they leave the server."
        actions={
          <>
            <Button tone="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button tone="primary" disabled={pending} onClick={() => void submit()}>
              Create database
            </Button>
          </>
        }
      >
        {error && <ErrorNotice error={error} />}
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <span className="text-small font-medium text-text-2">Size</span>
            <Select
              value={size}
              onValueChange={(value) => {
                const next = choiceOf(SIZES, value);
                if (next !== undefined) setSize(next);
              }}
            >
              <SelectTrigger aria-label="Size">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SIZES.map((name) => (
                  <SelectItem key={name} value={name}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-small font-medium text-text-2">Backup storage</span>
            <Select value={storage} onValueChange={setStorage}>
              <SelectTrigger aria-label="Backup storage">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_STORAGE}>None (preview environments only)</SelectItem>
                {(storages.data ?? []).map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
