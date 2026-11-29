import { createFileRoute } from "@tanstack/react-router";
import { ServiceScopeGate } from "@/components/scope-gate";
import { ServiceReleases } from "@/features/services/releases";

// Releases and rollback (S08): the retained releases, and a rollback to one of them (FR-022).
export const Route = createFileRoute("/_app/p/$project/e/$env/s/$service/releases")({
  component: ReleasesRoute,
});

function ReleasesRoute() {
  const { project, env, service } = Route.useParams();
  return (
    <ServiceScopeGate project={project} env={env} service={service}>
      {(scope) => <ServiceReleases scope={scope} />}
    </ServiceScopeGate>
  );
}
