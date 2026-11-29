import { createFileRoute } from "@tanstack/react-router";
import { ServiceScopeGate } from "@/components/scope-gate";
import { DomainsScreen } from "@/features/domains/domains-screen";

// Service domains (S10): the automatic subdomain, custom domains and their verification (FR-024).
export const Route = createFileRoute("/_app/p/$project/e/$env/s/$service/domains")({
  component: DomainsRoute,
});

function DomainsRoute() {
  const { project, env, service } = Route.useParams();
  return (
    <ServiceScopeGate project={project} env={env} service={service}>
      {(scope) => <DomainsScreen scope={scope} />}
    </ServiceScopeGate>
  );
}
