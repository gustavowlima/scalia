import { IconDatabase } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { AppShell, EmptyState } from "@/components";
import { DatabasePageView } from "@/features/databases/database-page-view";
import type { RecoveryState } from "@/features/databases/db-model";
import {
  DatabaseDrawer,
  type DatabaseSaveInput,
} from "@/features/databases/drawer/database-drawer";
import { type DatabaseScope, useDatabaseScope } from "@/features/databases/use-database-scope";
import { useProjectServices } from "@/lib/project-services";
import { routes } from "@/lib/routes";
import { roleAtLeast, useMyRole } from "@/lib/scope";
import { call, type Panel } from "@/rpc/client";
import { toUiError } from "@/rpc/errors";
import { queryClient, rpcMutation, rpcQuery } from "@/rpc/query";

// S13 Database page: resolves project, environment and database by name, then shows the database (FR-027, FR-051).
export function DatabasePageScreen({
  projectSlug,
  envName,
  databaseId,
}: {
  projectSlug: string;
  envName: string;
  databaseId: string;
}) {
  const scope = useDatabaseScope(projectSlug, envName, databaseId);
  if (scope.status === "loading") {
    return (
      <AppShell
        current="projects"
        title="Database"
        crumbs={`${projectSlug} / ${envName}`}
        width="wide"
      >
        <p className="px-1 text-body text-text-muted">Loading database…</p>
      </AppShell>
    );
  }
  if (scope.status === "missing") {
    return (
      <AppShell
        current="projects"
        title="Database"
        crumbs={`${projectSlug} / ${envName}`}
        width="wide"
      >
        <EmptyState
          title="Database not found"
          hint="Check the name in the environment. It may have been deleted."
          icon={<IconDatabase size={22} stroke={1.8} />}
        />
      </AppShell>
    );
  }
  return <DatabasePageLoaded scope={scope.value} projectSlug={projectSlug} envName={envName} />;
}

function DatabasePageLoaded({
  scope,
  projectSlug,
  envName,
}: {
  scope: DatabaseScope;
  projectSlug: string;
  envName: string;
}) {
  const navigate = useNavigate();
  const { database: db } = scope;
  const canManage = roleAtLeast(useMyRole(scope.orgId, scope.project.id), "admin");
  const services = useProjectServices(scope.project.id);
  const [open, setOpen] = useState(false);
  // The recovery window is read when the drawer opens; it is not needed for the page itself.
  const recoveryQuery = useQuery({
    ...rpcQuery(["database.recoveryWindow", db.id], (panel: Panel) =>
      panel["database.recoveryWindow"]({ id: db.id }),
    ),
    enabled: open,
    retry: false,
  });
  const recovery: RecoveryState = recoveryQuery.error
    ? { kind: "error", error: toUiError(recoveryQuery.error) }
    : recoveryQuery.data
      ? { kind: "ok", window: recoveryQuery.data }
      : { kind: "loading" };
  const save = rpcMutation(
    (panel: Panel, input: DatabaseSaveInput) =>
      panel["database.update"]({
        id: db.id,
        backup: input.backup,
        tunnel: input.tunnel,
        ...(input.consumers === undefined ? {} : { consumers: [...input.consumers] }),
        idempotencyKey: crypto.randomUUID(),
      }),
    [["database.list", scope.env.id]],
  );
  const onDelete = async () => {
    await call((panel) =>
      panel["database.delete"]({ databaseId: db.id, idempotencyKey: crypto.randomUUID() }),
    );
    await queryClient.invalidateQueries({ queryKey: ["database.list", scope.env.id] });
    await navigate(routes.envHome({ project: projectSlug, env: envName }));
  };
  return (
    <DatabasePageView
      crumbs={`${scope.project.name} / ${scope.env.name}`}
      db={db}
      preview={scope.env.kind === "preview"}
      canManage={canManage}
      restore={routes.databaseRestore({ project: projectSlug, env: envName, databaseId: db.id })}
      onConfigure={() => setOpen(true)}
      onDelete={onDelete}
      drawer={
        <DatabaseDrawer
          db={db}
          preview={scope.env.kind === "preview"}
          recovery={recovery}
          services={services}
          canManage={canManage}
          open={open}
          onOpenChange={setOpen}
          onSave={async (input) => {
            await save(input);
          }}
        />
      }
    />
  );
}
