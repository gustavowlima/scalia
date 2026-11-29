// Moving a replica to another VM for a drain (T074). The copy on the target is made the way a deploy makes a replica
// (createReplica: address on the target's block, bridge, firewall, secrets, image, unit, start), it must pass its health
// check, the edges are pointed at it, and only then is the source copy stopped and its VM's firewall applied again.
// Make-before-break: a failure before the source stop leaves the source copy running and names the step.
import { Conflict, type NoCapacity } from "@scalia/contracts";
import { Effect } from "effect";
import { makeAgentTransport } from "@/agent/transport";
import { ReplicaRows } from "@/deploy/replica-rows";
import {
  createReplica,
  probeReplica,
  type ReplicaServices,
  sizingOf,
} from "@/deploy/replica-start";
import { routeServiceTraffic } from "@/deploy/traffic";
import { applyVmFirewall, publishAddressSets } from "@/deploy/vm-firewall";
import { serviceTarget } from "@/rpc/access";
import { PanelStore } from "@/rpc/store";

const refuse = (cause: string, fix: string) => new Conflict({ cause, fix });

// The replicas a drain moves (the VmFleet's replicas in production): those that hold work, placed or running, each with its
// release. The store's replica list keeps stopped rows for logs, and carries no release (bug drain-stopped-replicas).
export const drainableReplicas = Effect.gen(function* () {
  const rows = yield* ReplicaRows;
  return (yield* rows.loaded).map((replica) => ({
    id: replica.id,
    vmId: replica.vmId,
    imageDigest: replica.imageDigest,
    desiredVersion: replica.releaseNumber,
  }));
});

// The agent's answer when the replica does not run on the source VM: it is already stopped there.
const NOT_RUNNING = /does not run on this VM|not running/;

export const moveReplicaProgram = (
  replicaId: string,
  toVmId: string,
): Effect.Effect<void, Conflict | NoCapacity, ReplicaServices> =>
  Effect.gen(function* () {
    const store = yield* PanelStore;
    const rows = yield* ReplicaRows;
    const loaded = (yield* rows.loaded).find((replica) => replica.id === replicaId);
    if (loaded === undefined)
      return yield* Effect.fail(
        refuse(
          `replica ${replicaId} is not placed or running, so it cannot be moved`,
          "Check the VM's replicas with vm.services",
        ),
      );
    const fromVmId = loaded.vmId;
    if (fromVmId === toVmId) return;
    const service = yield* Effect.promise(() => store.services.get(loaded.serviceId));
    const release = (yield* Effect.promise(() => store.releases.list(loaded.serviceId))).find(
      (item) => item.id === loaded.releaseId,
    );
    if (service === undefined || release === undefined)
      return yield* Effect.fail(
        refuse(
          `replica ${replicaId} has no recorded service or release`,
          "Check the service and its releases, then drain again; no replica was moved",
        ),
      );
    const sizing = sizingOf(service);
    if (!sizing.ok) return yield* Effect.fail(refuse(sizing.cause, sizing.fix));
    const target = yield* Effect.promise(() => serviceTarget(store, service));

    yield* rows.relocate(replicaId, toVmId);
    yield* createReplica({
      service,
      sizing: sizing.value,
      orgId: target.orgId,
      release,
      replicaId,
      imageDigest: release.imageDigest,
    });
    if (service.port !== undefined && service.healthCheck !== undefined) {
      const moved = yield* rows.find(replicaId);
      yield* probeReplica(service.port, service.healthCheck, {
        id: replicaId,
        vmId: toVmId,
        ip: moved?.ip ?? null,
      });
    }
    if (service.exposed === true) yield* routeServiceTraffic(service.id);

    const send = yield* makeAgentTransport(fromVmId);
    const stopped = yield* send({ op: "replica.stop", replicaId });
    if (!stopped.ok && !NOT_RUNNING.test(stopped.cause))
      return yield* Effect.fail(
        refuse(
          `the copy runs on ${toVmId} but the source copy on ${fromVmId} was not stopped: ${stopped.cause}`,
          "Stop it on the source VM by hand (systemctl stop <replica>.service), then drain again",
        ),
      );
    yield* applyVmFirewall(fromVmId);
    yield* publishAddressSets([fromVmId]);
  });
