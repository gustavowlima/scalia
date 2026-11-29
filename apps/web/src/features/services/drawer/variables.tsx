import { IconKey } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Button, Disclosure, EmptyState, ErrorNotice, VarRow } from "@/components";
import type { ServiceScope } from "@/lib/scope";
import type { Panel } from "@/rpc/client";
import { toUiError } from "@/rpc/errors";
import { rpcQuery } from "@/rpc/query";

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
}: {
  secrets: ReadonlyArray<{ readonly name: string }>;
  shared: ReadonlyArray<string>;
  linked?: ReadonlyArray<LinkedVariable>;
  onAdd?: () => void;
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
      {(secrets.length > 0 || linked.length > 0) && (
        <ul className="overflow-hidden rounded-card border border-border">
          {secrets.map((secret) => (
            <li key={`secret-${secret.name}`} className="not-last:border-b border-border">
              <VarRow kind="secret" name={secret.name} value="" />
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
    <VariablesView secrets={ownSecrets} shared={sharedSecrets.map((s) => s.name)} linked={linked} />
  );
}
