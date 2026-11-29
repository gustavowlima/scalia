// Drain planner for worker VMs (T074). Pure: the drain operation executes the moves it returns.

export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly cause: string; readonly fix: string };

// The release a replica runs is what the agent needs to start its copy elsewhere. It is optional until the replica record
// carries it; a drain that meets a replica without one refuses before it moves anything (vms/actions.ts).
export type ReplicaRef = {
  readonly id: string;
  readonly vmId: string;
  readonly imageDigest?: string;
  readonly desiredVersion?: number;
};
export type WorkerVm = { readonly id: string; readonly roles: ReadonlyArray<string> };
export type Move = { readonly replicaId: string; readonly targetVmId: string };

const DRAINING = "draining";
const WORKER = "worker";

// Make-before-break: each replica is recreated on its target before the old copy is removed,
// so the running count stays at replicas.length, which must be at least minAvailable.
// Targets are assigned round-robin; the input has no capacity data to balance on.
export const planDrain = (
  replicas: ReadonlyArray<ReplicaRef>,
  vms: ReadonlyArray<WorkerVm>,
  minAvailable: number,
): Result<ReadonlyArray<Move>> => {
  const draining = new Set(vms.filter((vm) => vm.roles.includes(DRAINING)).map((vm) => vm.id));
  // Only worker VMs take replicas, as the scheduler places them (bug drain-non-worker-target).
  const targets = vms.filter((vm) => !draining.has(vm.id) && vm.roles.includes(WORKER));
  const toMove = replicas.filter((replica) => draining.has(replica.vmId));
  if (toMove.length === 0) return { ok: true, value: [] };
  if (replicas.length < minAvailable)
    return {
      ok: false,
      cause: `${replicas.length} replicas are running, minAvailable is ${minAvailable}`,
      fix: "Wait until enough replicas are running before draining this VM",
    };
  const moves: Move[] = [];
  for (const [index, replica] of toMove.entries()) {
    const target = targets[index % targets.length];
    if (target === undefined)
      return {
        ok: false,
        cause: "no worker VM outside the drain set can take the replicas",
        fix: "Add a worker VM, or cancel the drain",
      };
    moves.push({ replicaId: replica.id, targetVmId: target.id });
  }
  return { ok: true, value: moves };
};
