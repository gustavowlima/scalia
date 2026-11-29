import { Effect } from "effect";
import type { ProjectOverview } from "@/features/projects/project-summary";
import { rpcQuery } from "@/rpc/query";

// The panel has no project-level summary yet, so a project's overview is three reads: its environments, the services
// of each, and the releases of each service. Fan-out is capped so a large project does not flood the panel.
export const projectOverviewQuery = (projectId: string) =>
  rpcQuery(["project.overview", projectId], (panel) =>
    Effect.gen(function* () {
      const envs = yield* panel["env.list"]({ projectId });
      const services = (yield* Effect.all(
        envs.map((env) => panel["service.list"]({ envId: env.id })),
        { concurrency: 4 },
      )).flat();
      const releases = (yield* Effect.all(
        services.map((service) => panel["release.list"]({ serviceId: service.id })),
        { concurrency: 4 },
      )).flat();
      return { envs, services, releases } satisfies ProjectOverview;
    }),
  );
