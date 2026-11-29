import { createFileRoute } from "@tanstack/react-router";
import { ServiceScopeGate } from "@/components/scope-gate";
import { MetricsScreen } from "@/features/metrics/metrics-screen";

// Service metrics (S09): CPU, memory and requests over the chosen period (FR-023).
export const Route = createFileRoute("/_app/p/$project/e/$env/s/$service/metrics")({
  component: MetricsRoute,
});

function MetricsRoute() {
  const { project, env, service } = Route.useParams();
  return (
    <ServiceScopeGate project={project} env={env} service={service}>
      {(scope) => <MetricsScreen scope={scope} />}
    </ServiceScopeGate>
  );
}
