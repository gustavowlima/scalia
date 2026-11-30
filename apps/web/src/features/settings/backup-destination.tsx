import type {
  StorageConnection,
  StorageConnectRequest,
  StorageTestResult,
} from "@scalia/contracts";
import { IconDatabase } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  Button,
  Callout,
  Dialog,
  DialogContent,
  EmptyState,
  ErrorNotice,
  GroupLabel,
  ListRow,
  RoleAction,
  RowGroup,
  Status,
} from "@/components";
import { SettingsShell } from "@/features/settings/settings-nav";
import {
  StorageConnectForm,
  type StorageFormInput,
} from "@/features/settings/storage-connect-form";
import { roleAtLeast, useMyRole } from "@/lib/scope";
import type { Panel } from "@/rpc/client";
import { toUiError, type UiError } from "@/rpc/errors";
import { rpcMutation, rpcQuery } from "@/rpc/query";

// S12 Backup destination (pXPNroGiXb): where database backups are kept. Connect a bucket, test it (the result names
// the operation that failed), remove it when no database uses it. Writes need admin (FR-046).
export function BackupDestination({ orgId }: { orgId: string }) {
  const canWrite = roleAtLeast(useMyRole(orgId, undefined), "admin");
  const [adding, setAdding] = useState(false);
  const listKey = ["storage.list", orgId];

  const list = useQuery({
    ...rpcQuery(listKey, (panel: Panel) => panel["storage.list"]({ orgId })),
    retry: false,
  });
  const connect = useMutation({
    mutationFn: rpcMutation(
      (panel: Panel, input: StorageConnectRequest) => panel["storage.connect"](input),
      [listKey],
    ),
  });
  const validate = useMutation({
    mutationFn: rpcMutation((panel: Panel, input: { storageId: string; idempotencyKey: string }) =>
      panel["storage.validate"](input),
    ),
  });
  const remove = useMutation({
    mutationFn: rpcMutation(
      (panel: Panel, input: { storageId: string; idempotencyKey: string }) =>
        panel["storage.remove"](input),
      [listKey],
    ),
  });

  const connections = list.data ?? [];
  const tested = validate.variables
    ? connections.find((c) => c.id === validate.variables?.storageId)
    : undefined;

  return (
    <SettingsShell
      current="storage"
      title="Backup destination"
      actions={
        <RoleAction allowed={canWrite} need="admin">
          <Button tone="primary" size="sm" onClick={() => setAdding(true)}>
            Add bucket
          </Button>
        </RoleAction>
      }
    >
      <div className="flex w-full flex-col gap-2.5 pb-[22px]">
        <p className="text-body text-text-muted">
          Where database backups are kept: an S3-compatible bucket of your own. Each database shows
          its backups and restores.
        </p>
        {list.isPending && (
          <p className="py-6 text-center text-body text-text-muted">Loading buckets…</p>
        )}
        {list.isError && <ErrorNotice error={toUiError(list.error)} />}
        {list.data && connections.length === 0 && (
          <EmptyState
            icon={<IconDatabase size={20} stroke={1.8} />}
            title="No backup bucket yet"
            hint="Connect an S3-compatible bucket before you create a database. Databases cannot be created without one."
          />
        )}
        {connections.length > 0 && (
          <StorageRows
            connections={connections}
            canWrite={canWrite}
            testingId={validate.isPending ? validate.variables?.storageId : undefined}
            error={remove.error ? toUiError(remove.error) : undefined}
            onTest={(storageId) =>
              validate.mutate({ storageId, idempotencyKey: crypto.randomUUID() })
            }
            onRemove={(storageId) =>
              remove.mutate({ storageId, idempotencyKey: crypto.randomUUID() })
            }
          />
        )}
        {tested && !validate.isPending && (
          <StorageTestPanel
            name={tested.name}
            result={validate.data}
            error={validate.error ? toUiError(validate.error) : undefined}
          />
        )}
      </div>
      <Dialog
        open={adding}
        onOpenChange={(open) => {
          if (!open) {
            connect.reset();
            setAdding(false);
          }
        }}
      >
        <DialogContent
          title="Connect a bucket"
          description="Scalia writes backups here. Use a key that can write, list and delete in this bucket only."
        >
          <StorageConnectForm
            pending={connect.isPending}
            error={connect.error ? toUiError(connect.error) : undefined}
            onSubmit={(input) =>
              connect.mutate(connectRequest(orgId, input), { onSuccess: () => setAdding(false) })
            }
          />
        </DialogContent>
      </Dialog>
    </SettingsShell>
  );
}

// The panel takes an empty prefix as no prefix at all.
const connectRequest = (orgId: string, input: StorageFormInput) => ({
  orgId,
  name: input.name,
  endpoint: input.endpoint,
  bucket: input.bucket,
  region: input.region,
  credentialSecretName: input.credentialSecretName,
  objectLock: input.objectLock,
  idempotencyKey: crypto.randomUUID(),
  ...(input.prefix === "" ? {} : { prefix: input.prefix }),
});

export function StorageRows({
  connections,
  canWrite,
  testingId,
  error,
  onTest,
  onRemove,
}: {
  connections: ReadonlyArray<typeof StorageConnection.Type>;
  canWrite: boolean;
  testingId?: string | undefined;
  error?: UiError | undefined;
  onTest: (storageId: string) => void;
  onRemove: (storageId: string) => void;
}) {
  return (
    <>
      <GroupLabel>Connected · {connections.length}</GroupLabel>
      <RowGroup>
        {connections.map((c) => (
          <ListRow
            key={c.id}
            title={c.name}
            desc={`${c.endpoint.replace(/^https?:\/\//, "")} · bucket ${c.bucket} · ${lastTestedText(c.lastTested)}`}
            trailing={
              <span className="flex items-center gap-3">
                <StorageState status={c.status} />
                <RoleAction allowed={canWrite} need="admin">
                  <Button
                    tone="ghost"
                    size="xs"
                    disabled={testingId === c.id}
                    onClick={() => onTest(c.id)}
                  >
                    {testingId === c.id ? "Testing…" : "Test"}
                  </Button>
                </RoleAction>
                <RoleAction allowed={canWrite} need="admin">
                  <Button tone="ghost" size="xs" onClick={() => onRemove(c.id)}>
                    Remove
                  </Button>
                </RoleAction>
              </span>
            }
          />
        ))}
      </RowGroup>
      {connections.map((c) =>
        c.objectLock === false ? (
          <Callout key={`lock-${c.id}`} tone="warning">
            Object Lock is off on {c.bucket}: anyone holding this key can delete your backups. Turn
            on Object Lock on the bucket to protect them.
          </Callout>
        ) : null,
      )}
      {connections.map((c) =>
        c.dependents && c.dependents.length > 0 ? (
          <p key={`dep-${c.id}`} className="text-small text-text-muted">
            {c.name} is used by {c.dependents.join(", ")}.
          </p>
        ) : null,
      )}
      {error && <ErrorNotice error={error} />}
    </>
  );
}

// "Never tested" until a test has run; then the time of the last test in UTC, to the minute.
// pXPNroGiXb: the last test's outcome in its tone; the panel's other words (pending…) stay muted.
function StorageState({ status }: { status: string }) {
  if (status === "failed") return <Status tone="danger">Test failed</Status>;
  if (status === "validated" || status === "ready") return <Status tone="success">Tested</Status>;
  return <Status tone="muted">{status}</Status>;
}

export const lastTestedText = (lastTested: string | null | undefined): string =>
  lastTested
    ? `Last tested ${new Date(lastTested).toISOString().slice(0, 16).replace("T", " ")} UTC`
    : "Never tested";

// The last test of one bucket. A failed test says which operation failed, from the panel's detail.
export function StorageTestPanel({
  name,
  result,
  error,
}: {
  name: string;
  result?: typeof StorageTestResult.Type | undefined;
  error?: UiError | undefined;
}) {
  return (
    <section className="flex flex-col gap-2.5">
      <GroupLabel>Last test of {name}</GroupLabel>
      <div className="flex flex-col gap-3 rounded-card border border-border bg-card p-4">
        {result && (
          <>
            <Status tone={result.passed ? "success" : "danger"}>
              {result.passed ? "Test passed" : "Test failed"}
            </Status>
            <p className="font-mono text-small text-text-2">{result.detail}</p>
          </>
        )}
        {error && <ErrorNotice error={error} />}
      </div>
    </section>
  );
}
