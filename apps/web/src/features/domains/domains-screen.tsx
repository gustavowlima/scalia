import { DomainsSection } from "@/features/domains/domains-section";
import { ServiceShell } from "@/features/services/service-shell";
import type { ServiceScope } from "@/lib/scope";

// The page form of the domains section (S10), under the service's tabs and header actions.
export function DomainsScreen({ scope }: { scope: ServiceScope }) {
  return (
    <ServiceShell scope={scope} current="domains">
      {() => <DomainsSection scope={scope} />}
    </ServiceShell>
  );
}
