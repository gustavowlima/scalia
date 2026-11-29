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
  // draining to draining: a drain that stopped part-way is run again and moves the replicas left.
  draining: ["draining", "cordoned", "maintenance", "decommissioned"],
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
  // issuing to verified: a first issuance that fails goes back to verified, so the daily job tries it again.
  issuing: ["active", "verified"],
  active: ["renewing"],
  // renewing to renewing: a renewal that a crash left in progress is run again where it stopped (as validating does).
  renewing: ["active", "renewal_failed", "renewing"],
  // renewal_failed to renewing: the daily renewal job retries a failed renewal from here, so the retry needs this edge.
  renewal_failed: ["renewing"],
};

// The statuses in which an ACME order presents its HTTP-01 challenge (FR-031). A first issuance runs in "issuing" (from
// "verified"); a renewal runs in "renewing", which an active domain enters first (active -> renewing above). The others
// are refused: pending_verification has no proof of control, and active or renewal_failed must move to renewing first.
export const canPresentChallenge = (status: keyof typeof DomainStatus): boolean =>
  status === "verified" || status === "issuing" || status === "renewing";

export const RestoreStatus: Machine<
  "pending" | "restoring" | "validating" | "awaiting_confirmation" | "switched" | "discarded"
> = {
  pending: ["restoring"],
  restoring: ["validating"],
  // validating to validating: a failed validation is run again where it failed, without leaving the phase.
  validating: ["validating", "awaiting_confirmation", "discarded"],
  awaiting_confirmation: ["switched", "discarded"],
  switched: [],
  discarded: [],
};

export const canTransition = <S extends string>(machine: Machine<S>, from: S, to: S): boolean =>
  machine[from].includes(to);
