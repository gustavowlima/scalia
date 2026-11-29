import { createFileRoute } from "@tanstack/react-router";
import { ServiceScopeGate } from "@/components/scope-gate";
import { LogsScreen } from "@/features/logs/logs-screen";

// Service logs (S09): the last hour, then the live stream (FR-023).
export const Route = createFileRoute("/_app/p/$project/e/$env/s/$service/logs")({
  component: LogsRoute,
});

function LogsRoute() {
  const { project, env, service } = Route.useParams();
  return (
    <ServiceScopeGate project={project} env={env} service={service}>
      {(scope) => <LogsScreen scope={scope} />}
    </ServiceScopeGate>
  );
}
