import { createFileRoute } from "@tanstack/react-router";
import { ServiceScopeGate } from "@/components/scope-gate";
import { ServiceOverview } from "@/features/services/overview";

// Service overview (S07): deploy by digest, the live phases and the configuration drawer (FR-022).
export const Route = createFileRoute("/_app/p/$project/e/$env/s/$service/")({
  component: ServiceRoute,
});

function ServiceRoute() {
  const { project, env, service } = Route.useParams();
  return (
    <ServiceScopeGate project={project} env={env} service={service}>
      {(scope) => <ServiceOverview scope={scope} />}
    </ServiceScopeGate>
  );
}
