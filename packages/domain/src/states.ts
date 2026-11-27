// State machines from data-model.md. A transition not listed here is illegal.

export type Machine<S extends string> = Readonly<Record<S, ReadonlyArray<S>>>;

export const ReleaseStatus: Machine<"pending" | "deploying" | "live" | "superseded" | "failed"> = {
  pending: ["deploying"],
  deploying: ["live", "failed"],
  live: ["superseded"],
  superseded: ["live"], // rollback brings a retained release back
  failed: [],
};

export const DeployPhase: Machine<
  | "pending"
  | "scaling_new"
  | "health_wait"
  | "shifting_traffic"
  | "done"
  | "rolling_back"
  | "rolled_back"
> = {
  pending: ["scaling_new"],
  scaling_new: ["health_wait", "rolling_back"],
  health_wait: ["shifting_traffic", "rolling_back"],
  shifting_traffic: ["done", "rolling_back"],
  done: [],
  rolling_back: ["rolled_back"],
  rolled_back: [],
};

export const VmState: Machine<
  | "registering"
  | "ready"
  | "cordoned"
  | "draining"
  | "maintenance"
  | "decommissioned"
  | "unreachable"
  | "drift"
> = {
  registering: ["ready"],
  ready: ["cordoned", "unreachable", "drift"],
  cordoned: ["ready", "draining", "maintenance"],
  draining: ["cordoned", "maintenance", "decommissioned"],
  maintenance: ["ready", "decommissioned"],
  decommissioned: [],
  unreachable: ["ready", "decommissioned"],
  drift: ["ready", "cordoned"],
};

export const DomainStatus: Machine<
  "pending_verification" | "verified" | "issuing" | "active" | "renewing" | "renewal_failed"
> = {
  pending_verification: ["verified"],
  verified: ["issuing"],
  issuing: ["active"],
  active: ["renewing"],
  renewing: ["active", "renewal_failed"],
  renewal_failed: ["renewing"],
};

export const RestoreStatus: Machine<
  "pending" | "restoring" | "validating" | "awaiting_confirmation" | "switched" | "discarded"
> = {
  pending: ["restoring"],
  restoring: ["validating"],
  validating: ["awaiting_confirmation", "discarded"],
  awaiting_confirmation: ["switched", "discarded"],
  switched: [],
  discarded: [],
};

export const canTransition = <S extends string>(machine: Machine<S>, from: S, to: S): boolean =>
  machine[from].includes(to);
