import { useState } from "react";
import { AddDomainButton, DomainsSection } from "@/features/domains/domains-section";
import { ServiceShell } from "@/features/services/service-shell";
import { roleAtLeast, type ServiceScope, useMyRole } from "@/lib/scope";

// The page form of the domains section (S10), under the service's tabs. Its header carries "Add domain", the frame's one
// primary (0lD-cnfdC6), in place of the service's default actions.
export function DomainsScreen({ scope }: { scope: ServiceScope }) {
  const [adding, setAdding] = useState(false);
  const canWrite = roleAtLeast(useMyRole(scope.orgId, scope.project.id), "admin");
  return (
    <ServiceShell
      scope={scope}
      current="domains"
      actions={<AddDomainButton canWrite={canWrite} onClick={() => setAdding(true)} />}
    >
      {() => <DomainsSection scope={scope} adding={adding} onAdding={setAdding} />}
    </ServiceShell>
  );
}
