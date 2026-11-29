import type { NewProjectApi } from "@/features/new-project/new-project-flow";
import { call, watch } from "@/rpc/client";
import { queryClient } from "@/rpc/query";

// The panel behind the New project flow. Each write carries a fresh idempotency key; the flow resumes with the ids it
// already has, so a retry never creates a second project or service (FR-013).
const key = () => crypto.randomUUID();

const healthCheck = (path: string) => ({
  path,
  intervalSeconds: 10,
  timeoutSeconds: 2,
  threshold: 3,
});

export const panelNewProjectApi: NewProjectApi = {
  createProject: async (input) => {
    const project = await call((panel) =>
      panel["project.create"]({ ...input, idempotencyKey: key() }),
    );
    void queryClient.invalidateQueries({ queryKey: ["project.list"] });
    return project;
  },
  createEnvironment: (input) =>
    call((panel) => panel["env.create"]({ ...input, kind: "standard", idempotencyKey: key() })),
  createService: ({ envId, name, port, replicas, healthPath }) =>
    call((panel) =>
      panel["service.create"]({
        envId,
        name,
        port,
        replicas,
        exposed: true,
        healthCheck: healthCheck(healthPath),
        idempotencyKey: key(),
      }),
    ),
  deploy: ({ serviceId, imageDigest, repository }) =>
    call((panel) =>
      panel["deploy.start"]({ serviceId, imageDigest, repository, idempotencyKey: key() }),
    ),
  watchOperation: (operationId, onPhase) =>
    watch(
      (panel) => panel["operation.watch"]({ operationId }),
      (event) => onPhase(event.phase),
    ),
};
