import type { Project } from "@scalia/contracts";
import { IconSearch } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type * as React from "react";
import { EmptyState } from "@/components/feedback";
import { Button } from "@/components/ui/button";
import { routes } from "@/lib/routes";
import { type ServiceScope, useOrgId, useServiceScope, useSession } from "@/lib/scope";
import type { Panel } from "@/rpc/client";
import { rpcQuery } from "@/rpc/query";

// FR-047: a service URL whose names do not resolve shows "not found" with a way back. Screens under
// /p/$project/e/$env/s/$service render through this gate, so the resolution and the not-found copy live in one place.
export function ServiceScopeGate({
  project,
  env,
  service,
  children,
}: {
  project: string;
  env: string;
  service: string;
  children: (scope: ServiceScope) => React.ReactNode;
}) {
  const scope = useServiceScope(project, env, service);
  if (scope.status === "loading") {
    return <p className="py-10 text-center text-body text-text-muted">Loading…</p>;
  }
  if (scope.status === "missing") {
    return <NotFound what="This service" />;
  }
  return children(scope.value);
}

function NotFound({ what = "This project" }: { what?: string }) {
  return (
    <EmptyState
      icon={<IconSearch size={20} stroke={1.8} />}
      title="Not found"
      hint={`${what} is not in a project you can see, or the address is wrong. Ask a member of the project for access.`}
      action={
        <Button asChild tone="secondary" size="sm">
          <Link {...routes.projects}>Back to projects</Link>
        </Button>
      }
    />
  );
}

// Project-level screens (/p/$project/...): the slug resolves to the project, or the screen shows "not found" (FR-047).
export function ProjectScopeGate({
  project,
  children,
}: {
  project: string;
  children: (scope: {
    readonly orgId: string;
    readonly project: typeof Project.Type;
  }) => React.ReactNode;
}) {
  const orgId = useOrgId();
  const session = useSession();
  const projects = useQuery({
    ...rpcQuery(["project.list", orgId], (panel: Panel) =>
      panel["project.list"]({ orgId: orgId ?? "" }),
    ),
    enabled: orgId !== undefined,
    retry: false,
  });
  if (session === undefined || (orgId !== undefined && projects.isPending)) {
    return <p className="py-10 text-center text-body text-text-muted">Loading…</p>;
  }
  const found = orgId === undefined ? undefined : projects.data?.find((p) => p.slug === project);
  if (orgId === undefined || found === undefined) {
    return <NotFound />;
  }
  return children({ orgId, project: found });
}
