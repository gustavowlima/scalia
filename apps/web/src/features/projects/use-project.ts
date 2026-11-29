import type { Project } from "@scalia/contracts";
import { useQuery } from "@tanstack/react-query";
import { useOrgId } from "@/lib/scope";
import type { Panel } from "@/rpc/client";
import type { UiError } from "@/rpc/errors";
import { toUiError } from "@/rpc/errors";
import { rpcQuery } from "@/rpc/query";

// The project a URL names: still loading, not visible to the person (FR-047), failed (with the panel's cause and fix),
// or found.
export type ProjectLookup =
  | { readonly status: "loading" }
  | { readonly status: "missing" }
  | { readonly status: "error"; readonly error: UiError }
  | { readonly status: "ok"; readonly value: typeof Project.Type };

// URLs carry the project slug; the panel answers ids.
export const useProjectBySlug = (slug: string): ProjectLookup => {
  const orgId = useOrgId();
  const projects = useQuery({
    ...rpcQuery(["project.list", orgId], (panel: Panel) =>
      panel["project.list"]({ orgId: orgId ?? "" }),
    ),
    enabled: orgId !== undefined,
    retry: false,
  });
  if (projects.isError) return { status: "error", error: toUiError(projects.error) };
  if (!projects.isSuccess) return { status: "loading" };
  const found = projects.data.find((p) => p.slug === slug);
  return found === undefined ? { status: "missing" } : { status: "ok", value: found };
};
