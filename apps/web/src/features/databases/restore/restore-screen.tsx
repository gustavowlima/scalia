import { useQuery } from "@tanstack/react-query";
import type { RecoveryState } from "@/features/databases/db-model";
import { RestoreView, TERMINAL_RESTORE } from "@/features/databases/restore/restore-view";
import { type DatabaseScope, useDatabaseScope } from "@/features/databases/use-database-scope";
import { routes } from "@/lib/routes";
import { roleAtLeast, useMyRole } from "@/lib/scope";
import type { Panel } from "@/rpc/client";
import { toUiError } from "@/rpc/errors";
import { rpcMutation, rpcQuery } from "@/rpc/query";

// S14 Restore. Resumes a running restore from restore.list (US5 #5); the list is polled only while one is running.
export function RestoreScreen({
  projectSlug,
  envName,
  databaseId,
}: {
  projectSlug: string;
  envName: string;
  databaseId: string;
}) {
  const scope = useDatabaseScope(projectSlug, envName, databaseId);
  if (scope.status !== "ok") {
    return (
      <RestoreView
        databaseLabel="database"
        crumbs={`${projectSlug} / ${envName}`}
        back={routes.envHome({ project: projectSlug, env: envName })}
        recovery={{ kind: "loading" }}
        restores={undefined}
        canManage={false}
        onStart={async () => {}}
        onConfirm={async () => {}}
        onDiscard={async () => {}}
        error={
          scope.status === "missing"
            ? {
                tag: "NotFound",
                cause: "This database was not found.",
                fix: "Check the name in the environment.",
              }
            : undefined
        }
      />
    );
  }
  return <RestoreLoaded scope={scope.value} projectSlug={projectSlug} envName={envName} />;
}

function RestoreLoaded({
  scope,
  projectSlug,
  envName,
}: {
  scope: DatabaseScope;
  projectSlug: string;
  envName: string;
}) {
  const { database: db } = scope;
  const canManage = roleAtLeast(useMyRole(scope.orgId, scope.project.id), "admin");
  const key = ["restore.list", db.id];
  const recoveryQuery = useQuery({
    ...rpcQuery(["database.recoveryWindow", db.id], (panel: Panel) =>
      panel["database.recoveryWindow"]({ id: db.id }),
    ),
    retry: false,
  });
  const recovery: RecoveryState = recoveryQuery.error
    ? { kind: "error", error: toUiError(recoveryQuery.error) }
    : recoveryQuery.data
      ? { kind: "ok", window: recoveryQuery.data }
      : { kind: "loading" };
  const restores = useQuery({
    ...rpcQuery(key, (panel: Panel) => panel["restore.list"]({ databaseId: db.id })),
    refetchInterval: (query) =>
      (query.state.data ?? []).some((r) => !TERMINAL_RESTORE.has(r.status)) ? 3000 : false,
    retry: false,
  });
  const start = rpcMutation(
    (panel: Panel, pointInTime: string) =>
      panel["database.restore"]({
        databaseId: db.id,
        pointInTime,
        idempotencyKey: crypto.randomUUID(),
      }),
    [key],
  );
  const confirm = rpcMutation(
    (panel: Panel, restoreId: string) =>
      panel["restore.confirm"]({ restoreId, idempotencyKey: crypto.randomUUID() }),
    [key, ["database.list", scope.env.id]],
  );
  const discard = rpcMutation(
    (panel: Panel, restoreId: string) =>
      panel["restore.discard"]({ restoreId, idempotencyKey: crypto.randomUUID() }),
    [key],
  );
  return (
    <RestoreView
      databaseLabel={`PostgreSQL ${db.version}`}
      crumbs={`${scope.project.name} / ${scope.env.name}`}
      back={routes.database({ project: projectSlug, env: envName, databaseId: db.id })}
      recovery={recovery}
      restores={restores.data}
      error={restores.error ? toUiError(restores.error) : undefined}
      canManage={canManage}
      onStart={async (pointInTime) => {
        await start(pointInTime);
      }}
      onConfirm={async (restoreId) => {
        await confirm(restoreId);
      }}
      onDiscard={async (restoreId) => {
        await discard(restoreId);
      }}
    />
  );
}
