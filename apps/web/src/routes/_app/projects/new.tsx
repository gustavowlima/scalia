import { createFileRoute } from "@tanstack/react-router";
import { NewProjectFlow } from "@/features/new-project/new-project-flow";
import { panelNewProjectApi } from "@/features/new-project/panel-api";
import { roleAtLeast, useMyRole, useOrgId } from "@/lib/scope";

// New project (`/projects/new`, FR-035). Creating a project needs admin+ (FR-040).
export const Route = createFileRoute("/_app/projects/new")({ component: NewProjectRoute });

function NewProjectRoute() {
  const orgId = useOrgId();
  const canCreate = roleAtLeast(useMyRole(orgId, undefined), "admin");
  if (orgId === undefined) return null;
  return <NewProjectFlow api={panelNewProjectApi} orgId={orgId} canCreate={canCreate} />;
}
