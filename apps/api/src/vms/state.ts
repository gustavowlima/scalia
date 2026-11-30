// The VM state a boot report moves a VM to (T073, FR-061; spec os-agnostic-hosts). Pure: the caller persists the returned state.
// The host's operating system is reported for display only, so a report never isolates a VM: an upgrade of the host is routine.

import { canTransition, VmState } from "@scalia/domain";

export type VmStateName = keyof typeof VmState;
export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly cause: string; readonly fix: string };

// The first boot report finishes a registration (bug registering-never-ready): a registering VM becomes ready. Any other state is
// kept; the report is contact and facts, not a state change.
export const bootReportState = (current: VmStateName): Result<VmStateName> =>
  current !== "registering"
    ? { ok: true, value: current }
    : canTransition(VmState, current, "ready")
      ? { ok: true, value: "ready" }
      : {
          ok: false,
          cause: "VM cannot move from registering to ready",
          fix: "Check the VM state machine in packages/domain/src/states.ts",
        };

// The replicas a host runs that the panel never placed on it (bug orphan-replicas-after-reenroll): left by a previous registration
// of the host, under another VM id. Decided only on the report that finishes a registration: a registering VM receives no
// replicas, so nothing is starting or moving on it. On any other report a move can have relocated a row before its source copy
// stops (deploy/replica-move.ts), so nothing is called unknown there.
export const unknownReplicasAtRegistration = (
  current: VmStateName,
  reported: ReadonlyArray<string>,
  recordedOnVm: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  if (current !== "registering") return [];
  const known = new Set(recordedOnVm);
  return [...new Set(reported)].filter((id) => !known.has(id));
};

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
