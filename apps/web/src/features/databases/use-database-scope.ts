import type { Environment } from "@scalia/contracts";
import { useQuery } from "@tanstack/react-query";
import type { DbRow } from "@/features/databases/db-model";
import { type Resolved, useOrgId } from "@/lib/scope";
import type { Panel } from "@/rpc/client";
import { rpcQuery } from "@/rpc/query";

export type DatabaseScope = {
  readonly orgId: string;
  readonly project: { readonly id: string; readonly name: string };
  // kind tells a preview environment, whose databases may run without backups (FR-050).
  readonly env: Pick<typeof Environment.Type, "id" | "name" | "kind">;
  readonly database: DbRow;
};

// project slug → environment name → database id. Same rule as useServiceScope: a name the caller cannot see is "missing"
// (FR-047). The database comes from database.list, which carries the backup and tunnel fields the drawer edits.
export const useDatabaseScope = (
  projectSlug: string,
  envName: string,
  databaseId: string,
): Resolved<DatabaseScope> => {
  const orgId = useOrgId();
  const projects = useQuery({
    ...rpcQuery(["project.list", orgId], (panel: Panel) =>
      panel["project.list"]({ orgId: orgId ?? "" }),
    ),
    enabled: orgId !== undefined,
    retry: false,
  });
  const project = projects.data?.find((p) => p.slug === projectSlug);
  const envs = useQuery({
    ...rpcQuery(["env.list", project?.id], (panel: Panel) =>
      panel["env.list"]({ projectId: project?.id ?? "" }),
    ),
    enabled: project !== undefined,
    retry: false,
  });
  const env = envs.data?.find((e) => e.name === envName);
  const dbs = useQuery({
    ...rpcQuery(["database.list", env?.id], (panel: Panel) =>
      panel["database.list"]({ envId: env?.id ?? "" }),
    ),
    enabled: env !== undefined,
    retry: false,
  });

  if (orgId === undefined || projects.isPending) return { status: "loading" };
  if (project === undefined) return { status: "missing" };
  if (envs.isPending) return { status: "loading" };
  if (env === undefined) return { status: "missing" };
  if (dbs.isPending) return { status: "loading" };
  const database = dbs.data?.find((d) => d.id === databaseId);
  if (database === undefined) return { status: "missing" };
  return { status: "ok", value: { orgId, project, env, database } };
};
