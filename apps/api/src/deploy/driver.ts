// Replica driver port (T074). The VM-side driver that moves replicas lives in apps/agent and is not built yet.
// Handlers depend on this interface only. The default refuses every step, so a deploy rolls back instead of
// reporting a success that never happened.
import type { StepOutcome, Steps } from "@/deploy/operation";
import type { ReplicaAction } from "@/deploy/plan";

export type ReplicaDriver = {
  readonly scaleNew: (
    serviceId: string,
    imageDigest: string,
    actions: ReadonlyArray<ReplicaAction>,
  ) => Promise<StepOutcome>;
  readonly awaitHealth: (serviceId: string) => Promise<StepOutcome>;
  readonly shiftTraffic: (serviceId: string, imageDigest: string) => Promise<StepOutcome>;
  readonly rollback: (serviceId: string) => Promise<StepOutcome>;
};

export const NO_VM_DRIVER_CAUSE =
  "no VM driver is configured: the agent driver that moves replicas is not connected to the panel";
export const NO_VM_DRIVER_FIX =
  "Configure the VM driver from apps/agent and start the panel with it. No replica was moved and no release changed.";

const unconfigured = async (): Promise<StepOutcome> => ({
  ok: false,
  cause: NO_VM_DRIVER_CAUSE,
  fix: NO_VM_DRIVER_FIX,
});

export const unconfiguredReplicaDriver: ReplicaDriver = {
  scaleNew: unconfigured,
  awaitHealth: unconfigured,
  shiftTraffic: unconfigured,
  rollback: unconfigured,
};

// Binds one driver and one operation's inputs to the Steps the deploy engine runs.
export const stepsFor = (
  driver: ReplicaDriver,
  serviceId: string,
  imageDigest: string,
  actions: ReadonlyArray<ReplicaAction>,
): Steps => ({
  scaleNew: () => driver.scaleNew(serviceId, imageDigest, actions),
  awaitHealth: () => driver.awaitHealth(serviceId),
  shiftTraffic: () => driver.shiftTraffic(serviceId, imageDigest),
  rollback: () => driver.rollback(serviceId),
});
