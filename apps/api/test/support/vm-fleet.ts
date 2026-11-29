// The one fake of VmFleet: the testkit simulator. VM states and replica counts come from the simulator; a move is
// make-before-break (the target gains its copy before the source gives one up), as the agents do it.

import type { Cluster } from "@scalia/testkit";
import { Effect, Layer } from "effect";
import { VmFleet, type VmFleetShape } from "@/vms/actions";

const RELEASE = { releaseId: "api-r1", image: "registry.local/api:1" };
// The release digest a replica record carries (ReplicaRef.imageDigest): the agent needs it to start a copy elsewhere.
const DIGEST = `sha256:${"a".repeat(64)}`;

export const simulatedFleet = (
  cluster: Cluster,
  overrides: Partial<VmFleetShape> = {},
): Layer.Layer<VmFleet> => {
  // Each desired state the fleet sends is one version above the VM's current one, so the VM always accepts it.
  const countOf = (vmId: string): number => cluster.desiredReplicas(vmId).length;
  const apply = (vmId: string, count: number): void => {
    const current = cluster.vms().find((vm) => vm.id === vmId)?.desiredVersion ?? 0;
    cluster.applyDesired(vmId, {
      version: current + 1,
      replicas: count === 0 ? [] : [{ ...RELEASE, count }],
    });
  };
  const shape: VmFleetShape = {
    vms: Effect.sync(() =>
      cluster.vms().map((vm) => ({ id: vm.id, roles: vm.roles, state: vm.state })),
    ),
    replicas: Effect.sync(() =>
      cluster
        .vms()
        .filter((vm) => vm.state !== "decommissioned")
        .flatMap((vm) =>
          cluster.desiredReplicas(vm.id).map((replica) => ({
            id: replica.id,
            vmId: vm.id,
            imageDigest: DIGEST,
            desiredVersion: vm.desiredVersion ?? 0,
          })),
        ),
    ),
    setState: (vmId, state) => Effect.sync(() => cluster.setState(vmId, state)),
    moveReplica: ({ fromVmId, toVmId }) =>
      Effect.sync(() => {
        apply(toVmId, countOf(toVmId) + 1);
        apply(fromVmId, countOf(fromVmId) - 1);
      }),
    // The simulator refuses a decommissioned VM by its state, so revoking the certificate is cutting its connection.
    revokeCertificate: (vmId) => Effect.sync(() => cluster.disconnect(vmId)),
    // The simulator has no disk.
    wipeDisk: () => Effect.void,
    ...overrides,
  };
  return Layer.succeed(VmFleet, shape);
};
