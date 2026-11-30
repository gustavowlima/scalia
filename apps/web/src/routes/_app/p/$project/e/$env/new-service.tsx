import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { ProjectScopeGate } from "@/components/scope-gate";
import { NewServiceForm } from "@/features/services/new-service";
import { routes } from "@/lib/routes";
import { roleAtLeast, useEnvs, useMyRole } from "@/lib/scope";
import { call } from "@/rpc/client";
import { queryClient } from "@/rpc/query";

// S06 New service (mjDSueiRFU): a service in an existing environment (specs/web-closing FR-001 to FR-003). Outside /s/,
// so a service named "new" keeps its own URL.
export const Route = createFileRoute("/_app/p/$project/e/$env/new-service")({
  component: NewServiceRoute,
});

function NewServiceRoute() {
  const { project, env } = Route.useParams();
  return (
    <ProjectScopeGate project={project}>
      {(scope) => (
        <Resolved orgId={scope.orgId} projectId={scope.project.id} slug={project} envName={env} />
      )}
    </ProjectScopeGate>
  );
}

function Resolved({
  orgId,
  projectId,
  slug,
  envName,
}: {
  orgId: string;
  projectId: string;
  slug: string;
  envName: string;
}) {
  const navigate = useNavigate();
  const envs = useEnvs(projectId);
  const canCreate = roleAtLeast(useMyRole(orgId, projectId), "deployer");
  const env = envs.data?.find((e) => e.name === envName);
  if (envs.isPending)
    return <p className="py-10 text-center text-body text-text-muted">Loading…</p>;
  if (env === undefined) {
    return (
      <p className="py-10 text-center text-body text-text-muted">
        This environment is not in the project. Check the address.
      </p>
    );
  }
  return (
    <NewServiceForm
      crumbs={`${slug} / ${env.name}`}
      canCreate={canCreate}
      cancel={routes.envHome({ project: slug, env: env.name })}
      onCreate={async (input) => {
        const created = await call((panel) =>
          panel["service.create"]({ ...input, envId: env.id, idempotencyKey: crypto.randomUUID() }),
        );
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["service.list", env.id] }),
          queryClient.invalidateQueries({ queryKey: ["project.overview", projectId] }),
        ]);
        await navigate(routes.service({ project: slug, env: env.name, service: created.name }));
      }}
    />
  );
}
