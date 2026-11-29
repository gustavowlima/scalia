import type { Service, ServiceUpdateRequest } from "@scalia/contracts";

// The drawer edits a copy of the service. Only what the person changed is sent (service.update is a partial).
export type Draft = {
  readonly port: string;
  readonly exposed: boolean;
  readonly replicas: string;
  readonly healthPath: string;
  readonly timeoutSeconds: string;
};

export const draftOf = (service: typeof Service.Type): Draft => ({
  port: String(service.port),
  exposed: service.exposed,
  replicas: String(service.replicas),
  healthPath: service.healthCheck.path,
  timeoutSeconds: String(service.healthCheck.timeoutSeconds),
});

// Builds the partial update from the draft. Health check fields not on screen (interval, threshold) keep their value.
export const updateFor = (
  draft: Draft,
  service: typeof Service.Type,
): Omit<ServiceUpdateRequest, "serviceId" | "idempotencyKey"> => {
  const patch: {
    port?: number;
    replicas?: number;
    exposed?: boolean;
    healthCheck?: (typeof Service.Type)["healthCheck"];
  } = {};
  if (Number(draft.port) !== service.port) patch.port = Number(draft.port);
  if (Number(draft.replicas) !== service.replicas) patch.replicas = Number(draft.replicas);
  if (draft.exposed !== service.exposed) patch.exposed = draft.exposed;
  const hc = service.healthCheck;
  if (draft.healthPath !== hc.path || Number(draft.timeoutSeconds) !== hc.timeoutSeconds) {
    patch.healthCheck = {
      ...hc,
      path: draft.healthPath,
      timeoutSeconds: Number(draft.timeoutSeconds),
    };
  }
  return patch;
};
