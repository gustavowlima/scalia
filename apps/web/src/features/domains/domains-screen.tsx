import { AppShell } from "@/components";
import { DomainsSection } from "@/features/domains/domains-section";
import type { ServiceScope } from "@/lib/scope";

// The page form of the domains section (S10). The service's own tabs are drawn by the service shell.
export function DomainsScreen({ scope }: { scope: ServiceScope }) {
  return (
    <AppShell
      current="projects"
      crumbs={`${scope.project.name} / ${scope.env.name}`}
      title={scope.service.name}
    >
      <DomainsSection scope={scope} />
    </AppShell>
  );
}
