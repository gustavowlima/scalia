import { useQueries, useQuery } from "@tanstack/react-query";
import type { Panel } from "@/rpc/client";
import { rpcQuery } from "@/rpc/query";

// A service of the project, with the name of its environment, for pickers that list the whole project (FR-025, FR-027).
export type ProjectService = { readonly id: string; readonly name: string; readonly env: string };

// The services of every environment of the project. Empty until the lists load; a failed list is left out.
export const useProjectServices = (projectId: string): ReadonlyArray<ProjectService> => {
  const envs = useQuery({
    ...rpcQuery(["env.list", projectId], (panel: Panel) => panel["env.list"]({ projectId })),
    retry: false,
  });
  const envList = envs.data ?? [];
  const lists = useQueries({
    queries: envList.map((env) => ({
      ...rpcQuery(["service.list", env.id], (panel: Panel) =>
        panel["service.list"]({ envId: env.id }),
      ),
      retry: false,
    })),
  });
  return envList.flatMap((env, i) =>
    (lists[i]?.data ?? []).map((service) => ({
      id: service.id,
      name: service.name,
      env: env.name,
    })),
  );
};
