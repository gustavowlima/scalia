import { createFileRoute } from "@tanstack/react-router";
import { ProjectScopeGate } from "@/components/scope-gate";
import { SecretsScreen } from "@/features/secrets/secrets-screen";

// Project secrets (S11): metadata, new secrets and new versions (FR-025, FR-045).
export const Route = createFileRoute("/_app/p/$project/secrets")({
  component: SecretsRoute,
});

function SecretsRoute() {
  const { project } = Route.useParams();
  return (
    <ProjectScopeGate project={project}>
      {(scope) => <SecretsScreen orgId={scope.orgId} project={scope.project} />}
    </ProjectScopeGate>
  );
}
