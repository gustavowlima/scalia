import type { Project } from "@scalia/contracts";
import { useQueries, useQuery } from "@tanstack/react-query";
import { projectOverviewQuery } from "@/features/projects/overview-query";
import type { ProjectOverview } from "@/features/projects/project-summary";
import { useOrgId } from "@/lib/scope";
import type { Panel } from "@/rpc/client";
import { toUiError, type UiError } from "@/rpc/errors";
import { rpcQuery } from "@/rpc/query";

// One project the person can see, with its overview once the panel has answered.
export type ProjectEntry = {
  readonly project: typeof Project.Type;
  readonly overview: ProjectOverview | undefined;
  readonly overviewFailed: boolean;
};

export type ProjectList =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly error: UiError }
  | { readonly status: "ready"; readonly entries: ReadonlyArray<ProjectEntry> };

// The projects of the organization the person has a role in (FR-021), each with its overview. Shared by the
// project list and the dashboard so both read the same cache.
export const useProjectList = (): ProjectList => {
  const orgId = useOrgId();
  const projects = useQuery({
    ...rpcQuery(["project.list", orgId], (panel: Panel) =>
      panel["project.list"]({ orgId: orgId ?? "" }),
    ),
    enabled: orgId !== undefined,
    retry: false,
  });
  const list = projects.data ?? [];
  const overviews = useQueries({ queries: list.map((p) => projectOverviewQuery(p.id)) });
  if (projects.isError) return { status: "error", error: toUiError(projects.error) };
  if (!projects.isSuccess) return { status: "loading" };
  return {
    status: "ready",
    entries: list.map((project, i) => ({
      project,
      overview: overviews[i]?.data,
      overviewFailed: overviews[i]?.isError ?? false,
    })),
  };
};
