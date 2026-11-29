// VM OS digest drift and the VM state it moves to (T073, FR-061, ADR-006, ADR-031). Pure: the
// caller reads the stored digests and the current state, then persists the returned state.

import { canTransition, VmState } from "@scalia/domain";

export type VmStateName = keyof typeof VmState;
export type OsDigestResult = "match" | "drift" | "unknown";
export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly cause: string; readonly fix: string };

// "unknown" covers both a VM that has not reported a digest yet and a missing expected digest:
// neither gives a baseline to compare with, so the VM is not isolated on that evidence.
export const classifyVmOsDigest = ({
  reportedDigest,
  expectedDigest,
}: {
  readonly reportedDigest: string | null;
  readonly expectedDigest: string | null;
}): OsDigestResult => {
  if (reportedDigest === null || expectedDigest === null) return "unknown";
  return reportedDigest === expectedDigest ? "match" : "drift";
};

const move = (current: VmStateName, next: VmStateName): Result<VmStateName> =>
  canTransition(VmState, current, next)
    ? { ok: true, value: next }
    : {
        ok: false,
        cause: `VM cannot move from ${current} to ${next} on an OS digest result`,
        fix: "Check the VM state machine in packages/domain/src/states.ts before changing the digest rule",
      };

// A registering VM becomes ready on a match or an unknown result. Only a ready VM goes to drift, and only a drift VM returns to
// ready. A VM in any other state keeps its state: a digest result never moves cordoned or decommissioned VMs.
export const deriveVmState = ({
  current,
  osDigestResult,
}: {
  readonly current: VmStateName;
  readonly osDigestResult: OsDigestResult;
}): Result<VmStateName> => {
  // The first boot report finishes a registration (bug registering-never-ready): the VM is ready unless its digest differs.
  if (current === "registering" && osDigestResult !== "drift") return move(current, "ready");
  if (current === "ready" && osDigestResult === "drift") return move(current, "drift");
  if (current === "drift" && osDigestResult === "match") return move(current, "ready");
  return { ok: true, value: current };
};

// The boot report's digest check (T073): the reported digest against the expected one, then the state it moves the VM to.
// The result names the state to store; a VM that is not ready or drifted keeps its state on a match or an unknown.
export const applyOsDigestReport = ({
  current,
  reportedDigest,
  expectedDigest,
}: {
  readonly current: VmStateName;
  readonly reportedDigest: string | null;
  readonly expectedDigest: string | null;
}): Result<VmStateName> =>
  deriveVmState({
    current,
    osDigestResult: classifyVmOsDigest({ reportedDigest, expectedDigest }),
  });

const ISOLATING: ReadonlySet<VmStateName> = new Set<VmStateName>([
  // A VM that is still registering has no verified state yet, so it receives no replicas.
  "registering",
  "drift",
  "cordoned",
  "draining",
  "maintenance",
  "decommissioned",
  "unreachable",
]);

// The scheduler must not place new replicas on these VMs.
export const isolatesFromScheduling = (state: VmStateName): boolean => ISOLATING.has(state);
