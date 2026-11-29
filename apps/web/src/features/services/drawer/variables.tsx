import type { SecretDeleteRequest, SecretSetRequest } from "@scalia/contracts";
import { IconKey } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  Button,
  Dialog,
  DialogContent,
  Disclosure,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  VarRow,
} from "@/components";
import type { ServiceScope } from "@/lib/scope";
import type { Panel } from "@/rpc/client";
import { toUiError, type UiError } from "@/rpc/errors";
import { rpcMutation, rpcQuery } from "@/rpc/query";

// A database the service is linked to: the platform injects its URL as the service's DATABASE_URL (D-V1, C-13).
export type LinkedVariable = { readonly name: string; readonly from: string };

// S11 (FR-025, D-4): names and metadata only. A secret shows a lock and dots, never its value (SecretMeta). The
// service's own secrets come first; the project's shared secrets sit in a group that opens on demand; a linked
// database URL shows a link icon and the database it comes from. No per-environment values are shown.
export function VariablesView({
  secrets,
  shared,
  linked = [],
  onAdd,
  onDelete,
}: {
  secrets: ReadonlyArray<{ readonly name: string }>;
  shared: ReadonlyArray<string>;
  linked?: ReadonlyArray<LinkedVariable>;
  onAdd?: () => void;
  // Deletes one of the service's own secrets (FR-025). Absent: the rows have no delete action.
  onDelete?: (name: string) => void;
}) {
  if (secrets.length === 0 && shared.length === 0 && linked.length === 0) {
    return (
      <EmptyState
        icon={<IconKey size={20} stroke={1.8} />}
        title="No variables yet"
        hint="Variables reach the service as environment variables. A secret's value is never shown again after you save it."
        action={
          onAdd ? (
            <Button tone="secondary" size="sm" onClick={onAdd}>
              Add variable
            </Button>
          ) : undefined
        }
      />
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {onAdd && (
        <div className="flex justify-end">
          <Button tone="secondary" size="sm" onClick={onAdd}>
            Add variable
          </Button>
        </div>
      )}
      {(secrets.length > 0 || linked.length > 0) && (
        <ul className="overflow-hidden rounded-card border border-border">
          {secrets.map((secret) => (
            <li key={`secret-${secret.name}`} className="not-last:border-b border-border">
              <VarRow
                kind="secret"
                name={secret.name}
                value=""
                action={
                  onDelete ? (
                    <Button
                      tone="ghost"
                      size="xs"
                      aria-label={`Delete ${secret.name}`}
                      onClick={() => onDelete(secret.name)}
                    >
                      Delete
                    </Button>
                  ) : undefined
                }
              />
            </li>
          ))}
          {linked.map((variable) => (
            <li key={`linked-${variable.name}`} className="not-last:border-b border-border">
              <VarRow kind="linked" name={variable.name} value={`from ${variable.from}`} />
            </li>
          ))}
        </ul>
      )}
      {shared.length > 0 && (
        <Disclosure title={`Shared with every service · ${shared.length}`} hint={shared.join(", ")}>
          <ul className="overflow-hidden rounded-card border border-border">
            {shared.map((name) => (
              <li key={name} className="not-last:border-b border-border">
                <VarRow kind="secret" name={name} value="" />
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
    </div>
  );
}

// Reads the service's own secrets (scope service, FR-025), the project's shared secrets, and the databases this service
// is a consumer of. Names and metadata only: no value leaves the panel here (FR-045).
export function ServiceVariables({ scope }: { scope: ServiceScope }) {
  const projectId = scope.project.id;
  const serviceId = scope.service.id;
  const [editing, setEditing] = useState<
    { readonly mode: "add" } | { readonly mode: "delete"; readonly name: string } | undefined
  >(undefined);
  const setSecret = rpcMutation(
    (panel: Panel, input: SecretSetRequest) => panel["secret.set"](input),
    [["secret.list", "service", serviceId]],
  );
  const deleteSecret = rpcMutation(
    (panel: Panel, input: SecretDeleteRequest) => panel["secret.delete"](input),
    [["secret.list", "service", serviceId]],
  );
  const own = useQuery(
    rpcQuery(["secret.list", "service", serviceId], (panel: Panel) =>
      panel["secret.list"]({ scopeType: "service", scopeId: serviceId }),
    ),
  );
  const shared = useQuery(
    rpcQuery(["secret.list", "project", projectId], (panel: Panel) =>
      panel["secret.list"]({ scopeType: "project", scopeId: projectId }),
    ),
  );
  const databases = useQuery(
    rpcQuery(["database.list", scope.env.id], (panel: Panel) =>
      panel["database.list"]({ envId: scope.env.id }),
    ),
  );
  const failed = [own, shared, databases].find((query) => query.isError);
  if (failed?.isError) return <ErrorNotice error={toUiError(failed.error)} />;
  const [ownSecrets, sharedSecrets, dbs] = [own.data, shared.data, databases.data];
  if (ownSecrets === undefined || sharedSecrets === undefined || dbs === undefined)
    return <p className="py-6 text-center text-body text-text-muted">Loading…</p>;
  const linked = dbs
    .filter((db) => db.consumers?.includes(serviceId) === true)
    .map((db) => ({ name: "DATABASE_URL", from: db.name ?? db.id }));
  return (
    <>
      <VariablesView
        secrets={ownSecrets}
        shared={sharedSecrets.map((s) => s.name)}
        linked={linked}
        onAdd={() => setEditing({ mode: "add" })}
        onDelete={(name) => setEditing({ mode: "delete", name })}
      />
      {editing?.mode === "add" && (
        <AddSecretDialog
          onClose={() => setEditing(undefined)}
          onSave={async (name, value) => {
            await setSecret({
              scopeType: "service",
              scopeId: serviceId,
              name,
              value,
              idempotencyKey: globalThis.crypto.randomUUID(),
            });
          }}
        />
      )}
      {editing?.mode === "delete" && (
        <DeleteSecretDialog
          name={editing.name}
          onClose={() => setEditing(undefined)}
          onDelete={async () => {
            await deleteSecret({
              scopeType: "service",
              scopeId: serviceId,
              name: editing.name,
              idempotencyKey: globalThis.crypto.randomUUID(),
            });
          }}
        />
      )}
    </>
  );
}

const SECRET_NAME = /^[A-Z_][A-Z0-9_]*$/;

// Adds or replaces one of the service's secrets. The value is sent once and never shown again (FR-025, FR-045).
function AddSecretDialog({
  onClose,
  onSave,
}: {
  onClose: () => void;
  onSave: (name: string, value: string) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [nameError, setNameError] = useState<string | undefined>(undefined);
  const [error, setError] = useState<UiError | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const submit = async () => {
    if (!SECRET_NAME.test(name)) {
      setNameError(
        "Use capital letters, digits and underscores, starting with a letter or _, for example DATABASE_URL.",
      );
      return;
    }
    setNameError(undefined);
    setError(undefined);
    setPending(true);
    try {
      await onSave(name, value);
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
        title="Add variable"
        description="Stored as a secret and delivered to the service's replicas at the next deploy. The value is not shown again."
        actions={
          <>
            <Button tone="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button tone="primary" disabled={pending} onClick={() => void submit()}>
              Save
            </Button>
          </>
        }
      >
        {error && <ErrorNotice error={error} />}
        <div className="flex flex-col gap-4">
          <Field id="secret-name" label="Name" error={nameError}>
            <Input id="secret-name" value={name} onChange={(e) => setName(e.target.value.trim())} />
          </Field>
          <Field id="secret-value" label="Value">
            <Input
              id="secret-value"
              type="password"
              autoComplete="off"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// Deleting a secret is destructive: the service loses the value at its next deploy, so it is confirmed by name.
function DeleteSecretDialog({
  name,
  onClose,
  onDelete,
}: {
  name: string;
  onClose: () => void;
  onDelete: () => Promise<void>;
}) {
  const [error, setError] = useState<UiError | undefined>(undefined);
  const [pending, setPending] = useState(false);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={`Delete ${name}?`}
        description="The service's replicas lose this value at the next deploy. Its past versions stay in the audit trail."
        actions={
          <>
            <Button tone="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              tone="danger"
              disabled={pending}
              onClick={async () => {
                setPending(true);
                setError(undefined);
                try {
                  await onDelete();
                  onClose();
                } catch (cause) {
                  setError(toUiError(cause));
                } finally {
                  setPending(false);
                }
              }}
            >
              Delete
            </Button>
          </>
        }
      >
        {error && <ErrorNotice error={error} />}
      </DialogContent>
    </Dialog>
  );
}
