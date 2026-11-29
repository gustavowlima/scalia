// The VmFleet adapter over the store, the agent hub and the VM operation sender (T074). Reads and the state write go to
// the store; the certificate revocation is the hub's (the VM's stream ends and its renewal is refused). The replica move
// and the disk wipe are sends to the agent (vms/operations.ts); a refused send stops the step with its cause.
import type { VmOperation } from "@scalia/contracts";
import { Effect, Layer } from "effect";
import { AgentHub } from "@/agent/hub";
import { PanelStore, type Store } from "@/rpc/store";
import { VmFleet, type VmFleetShape, VmHostFailed } from "@/vms/actions";
import { VmOperationSender, type VmOperationSenderShape } from "@/vms/operations";

export type FleetPorts = {
  readonly store: Store;
  readonly revoke: VmFleetShape["revokeCertificate"];
  readonly send: VmOperationSenderShape["send"];
  // The full move of a replica (deploy/replica-move.ts: unit, address, firewall, secrets and health on the target, then the
  // source stop). Absent: the in-memory panel's move, which only starts the copy and stops the source.
  readonly move?: VmFleetShape["moveReplica"] | undefined;
  // The replicas that hold work, with their release (deploy/replica-move.ts drainableReplicas). Absent: the store's list,
  // which the in-memory panel fills with the release.
  readonly replicas?: VmFleetShape["replicas"] | undefined;
};

// The fleet over the given store and agent ports. Plain data: the RPC handlers build it without a layer.
export const storeFleet = ({ store, revoke, send, move, replicas }: FleetPorts): VmFleetShape => {
  // One agent refusal becomes the step's failure. The VM's state is not changed by a failed step.
  const sendOrFail = (vmId: string, operation: VmOperation, prefix: string) =>
    Effect.gen(function* () {
      const result = yield* send(vmId, operation);
      if (!result.ok)
        return yield* Effect.fail(
          new VmHostFailed({ cause: `${prefix}${result.cause}`, fix: result.fix }),
        );
    });

  return {
    vms: Effect.promise(() => store.vms.list()).pipe(
      Effect.map((vms) =>
        vms.map((vm) => ({ id: vm.id, roles: vm.roles, state: vm.state, orgId: vm.orgId })),
      ),
    ),
    replicas: replicas ?? Effect.promise(() => store.replicas.list()),
    setState: (vmId, state) =>
      Effect.promise(async () => {
        const vm = await store.vms.get(vmId);
        if (vm !== undefined) await store.vms.put({ ...vm, state });
      }),
    // Make-before-break: the copy starts on the target first; the source copy stops only after that answer is ok.
    moveReplica: (replicaMove) =>
      move !== undefined
        ? move(replicaMove)
        : Effect.gen(function* () {
            const move = replicaMove;
            yield* sendOrFail(
              move.toVmId,
              {
                op: "replica.start",
                replicaId: move.replicaId,
                imageDigest: move.imageDigest,
                desiredVersion: move.desiredVersion,
              },
              "the replica copy did not start on the target VM: ",
            );
            yield* sendOrFail(
              move.fromVmId,
              { op: "replica.stop", replicaId: move.replicaId },
              `the copy runs on ${move.toVmId} but the source copy was not stopped: `,
            );
          }),
    revokeCertificate: revoke,
    wipeDisk: (vmId) =>
      sendOrFail(
        vmId,
        { op: "disk.wipe", confirm: "erase-state-disk" },
        "the state disk was not erased: ",
      ),
  };
};

// Production: the hub revokes the certificate (the VM's stream ends and its renewals are refused). Held in memory: a
// restart keeps the VM's state, and the certificate lasts 24 hours at most.
export const storeVmFleet = (
  move?: VmFleetShape["moveReplica"],
  replicas?: VmFleetShape["replicas"],
) =>
  Layer.effect(
    VmFleet,
    Effect.gen(function* () {
      const store = yield* PanelStore;
      const hub = yield* AgentHub;
      const sender = yield* VmOperationSender;
      return storeFleet({
        store,
        revoke: (vmId) => hub.revoke(vmId),
        send: sender.send,
        move,
        replicas,
      });
    }),
  );
