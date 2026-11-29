// VM lifecycle actions (T074, FR-062, ADR-031): cordon, drain, maintenance, decommission. Every action asks the state
// machine (packages/domain/src/states.ts) whether the move is allowed, then checks the fleet facts it needs (replicas
// left on the VM, a drain plan), then runs its side effects through the VmFleet service.
import { Conflict, DrainWouldBreakAvailability, NotFound } from "@scalia/contracts";
import { canTransition, VmState } from "@scalia/domain";
import { Context, Data, Effect } from "effect";
import { planDrain, type ReplicaRef, type WorkerVm } from "@/vms/drain";
import { isolatesFromScheduling, type VmStateName } from "@/vms/state";

export type ActionVm = {
  readonly id: string;
  readonly roles: ReadonlyArray<string>;
  readonly state: VmStateName;
  // The VM's organization: a drain moves replicas only to VMs of the same one (bug drain-cross-org-target). Absent in the
  // testkit simulator, whose VMs all belong to one organization.
  readonly orgId?: string;
};

// A side effect on a VM host (the agent) failed. The action stops and the VM keeps the state it had.
export class VmHostFailed extends Data.TaggedError("VmHostFailed")<{
  readonly cause: string;
  readonly fix: string;
}> {}

export type ReplicaMove = {
  readonly replicaId: string;
  readonly fromVmId: string;
  readonly toVmId: string;
  readonly imageDigest: string;
  readonly desiredVersion: number;
};

export type VmFleetShape = {
  readonly vms: Effect.Effect<ReadonlyArray<ActionVm>>;
  readonly replicas: Effect.Effect<ReadonlyArray<ReplicaRef>>;
  readonly setState: (vmId: string, state: VmStateName) => Effect.Effect<void>;
  // Make-before-break: the copy starts on the target VM before the source copy is removed.
  readonly moveReplica: (move: ReplicaMove) => Effect.Effect<void, VmHostFailed>;
  readonly revokeCertificate: (vmId: string) => Effect.Effect<void, VmHostFailed>;
  readonly wipeDisk: (vmId: string) => Effect.Effect<void, VmHostFailed>;
};

export class VmFleet extends Context.Service<VmFleet, VmFleetShape>()("api/vms/VmFleet") {}

const findVm = (vmId: string): Effect.Effect<ActionVm, NotFound, VmFleet> =>
  Effect.gen(function* () {
    const fleet = yield* VmFleet;
    const vm = (yield* fleet.vms).find((candidate) => candidate.id === vmId);
    if (vm === undefined)
      return yield* Effect.fail(
        new NotFound({ cause: `no VM with id ${vmId}`, fix: "Check the VM id with vm.list" }),
      );
    return vm;
  });

// The one place that refuses a move the machine does not allow. A decommissioned VM has no outgoing move, so every
// action on it lands here.
const requireTransition = (
  vm: ActionVm,
  to: VmStateName,
  fix: string,
): Effect.Effect<void, Conflict> =>
  canTransition(VmState, vm.state, to)
    ? Effect.void
    : Effect.fail(
        new Conflict({ cause: `vm "${vm.id}" is ${vm.state}; it cannot move to ${to}`, fix }),
      );

const replicasOn = (vmId: string, replicas: ReadonlyArray<ReplicaRef>): number =>
  replicas.filter((replica) => replica.vmId === vmId).length;

// Only a ready or drifted VM takes a cordon: a VM that is already cordoned, draining or retired is refused.
export const cordon = (vmId: string): Effect.Effect<void, NotFound | Conflict, VmFleet> =>
  Effect.gen(function* () {
    const fleet = yield* VmFleet;
    const vm = yield* findVm(vmId);
    yield* requireTransition(vm, "cordoned", "Cordon only a ready VM, or wait for it to recover");
    yield* fleet.setState(vm.id, "cordoned");
  });

// Moves every replica of the VM to another worker, make-before-break, and leaves the VM draining. The plan refuses
// the drain when no worker outside the drain set can take the replicas; nothing moves in that case.
// minAvailable is the replica count the fleet must keep running (0 disables that check).
export const drain = (
  vmId: string,
  minAvailable: number,
): Effect.Effect<
  number,
  NotFound | Conflict | DrainWouldBreakAvailability | VmHostFailed,
  VmFleet
> =>
  Effect.gen(function* () {
    const fleet = yield* VmFleet;
    const vm = yield* findVm(vmId);
    yield* requireTransition(vm, "draining", "Cordon the VM first, then drain it");
    const [vms, replicas] = yield* Effect.all([fleet.vms, fleet.replicas], {
      concurrency: "unbounded",
    });
    // planDrain marks the drain set by role; the VM being drained gets that mark here. VMs isolated from
    // scheduling are not move targets.
    const workers: ReadonlyArray<WorkerVm> = vms
      .filter((candidate) => candidate.orgId === vm.orgId)
      .filter((candidate) => candidate.id === vm.id || !isolatesFromScheduling(candidate.state))
      .map((candidate) => ({
        id: candidate.id,
        roles: candidate.id === vm.id ? [...candidate.roles, "draining"] : candidate.roles,
      }));
    const plan = planDrain(replicas, workers, minAvailable);
    if (!plan.ok)
      return yield* Effect.fail(
        new DrainWouldBreakAvailability({ cause: plan.cause, fix: plan.fix }),
      );
    const byId = new Map(replicas.map((replica) => [replica.id, replica]));
    // Every move is built before the VM changes state: a replica without its release stops the drain with nothing moved.
    const moves: ReplicaMove[] = [];
    for (const move of plan.value) {
      const replica = byId.get(move.replicaId);
      if (replica?.imageDigest === undefined || replica.desiredVersion === undefined)
        return yield* Effect.fail(
          new VmHostFailed({
            cause: `replica ${move.replicaId} has no release recorded, so its copy cannot be started on another VM`,
            fix: "Record the replica's image digest and desired version, then drain the VM again",
          }),
        );
      moves.push({
        replicaId: move.replicaId,
        fromVmId: replica.vmId,
        toVmId: move.targetVmId,
        imageDigest: replica.imageDigest,
        desiredVersion: replica.desiredVersion,
      });
    }
    yield* fleet.setState(vm.id, "draining");
    // Sequential on purpose: each move waits for the previous copy to be running on its target.
    yield* Effect.forEach(moves, (move) => fleet.moveReplica(move), { discard: true });
    return moves.length;
  });

// Maintenance needs a VM with no replicas left: the operator drains it first.
export const maintenance = (
  vmId: string,
): Effect.Effect<void, NotFound | Conflict | DrainWouldBreakAvailability, VmFleet> =>
  Effect.gen(function* () {
    const fleet = yield* VmFleet;
    const vm = yield* findVm(vmId);
    yield* requireTransition(vm, "maintenance", "Drain the VM first, then put it in maintenance");
    const onVm = replicasOn(vm.id, yield* fleet.replicas);
    if (onVm > 0)
      return yield* Effect.fail(
        new DrainWouldBreakAvailability({
          cause: `vm "${vm.id}" still runs ${onVm} replica(s)`,
          fix: "Drain the VM first, then put it in maintenance",
        }),
      );
    yield* fleet.setState(vm.id, "maintenance");
  });

// Retires a VM with no replicas left: its certificate is revoked first, so it cannot reconnect while the disk is
// wiped, and only then does the state change. A failed host step leaves the VM in its current state.
export const decommission = (
  vmId: string,
): Effect.Effect<void, NotFound | Conflict | DrainWouldBreakAvailability | VmHostFailed, VmFleet> =>
  Effect.gen(function* () {
    const fleet = yield* VmFleet;
    const vm = yield* findVm(vmId);
    yield* requireTransition(
      vm,
      "decommissioned",
      "Drain the VM or put it in maintenance first; a decommissioned VM cannot be used again",
    );
    const onVm = replicasOn(vm.id, yield* fleet.replicas);
    if (onVm > 0)
      return yield* Effect.fail(
        new DrainWouldBreakAvailability({
          cause: `vm "${vm.id}" still runs ${onVm} replica(s); decommission is refused until they are moved`,
          fix: "Drain the VM with vm.drain, then decommission it",
        }),
      );
    yield* fleet.revokeCertificate(vm.id);
    yield* fleet.wipeDisk(vm.id);
    yield* fleet.setState(vm.id, "decommissioned");
  });
