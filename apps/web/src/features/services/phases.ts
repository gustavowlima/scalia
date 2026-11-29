import type { Phase } from "@/components/states";

// The phases of a deploy, in order (decisions C-05). There is no build step: an image by digest is not built.
export const DEPLOY_PHASES: ReadonlyArray<Phase> = [
  { name: "pending", label: "Queued" },
  { name: "scaling_new", label: "Starting new replicas" },
  { name: "health_wait", label: "Waiting for health checks" },
  { name: "shifting_traffic", label: "Shifting traffic" },
  { name: "done", label: "Done" },
];

// rolling_back: the new release failed and the previous one keeps serving. rolled_back is the end of that path.
export const isRollingBack = (phase: string): boolean => phase === "rolling_back";

// A phase still in progress keeps the Converging state; done and rolled_back end the operation.
export const isOperationOver = (phase: string): boolean =>
  phase === "done" || phase === "rolled_back";
