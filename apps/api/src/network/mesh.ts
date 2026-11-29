// The WireGuard mesh of an organization (spec wireguard-mesh): every VM gets every other VM of its organization as a peer, with
// its key, its endpoint, its mesh address and its replica block, so an edge reaches the replicas of every worker through wg0.
// Sent at each boot report (agent/boot-report.ts), so a VM that registers or comes back learns the others and they learn it.
import { Effect } from "effect";
import type { AgentHub } from "@/agent/hub";
import { MESH_PORT } from "@/agent/register";
import { makeAgentTransport } from "@/agent/transport";
import { vmBlock } from "@/network/ipam";
import { renderWireguardPeers, type WgPeer } from "@/network/wireguard";
import type { Store, VmRecord } from "@/rpc/store";

// A VM's peer entry, or undefined when one of the facts is missing (FR-004).
export const peerOf = (vm: VmRecord): WgPeer | undefined => {
  if (vm.wgPublicKey === undefined || vm.wgEndpoint === undefined || vm.wgIp === undefined)
    return undefined;
  if (vm.replicaBlock === undefined) return undefined;
  const block = vmBlock(Number(vm.replicaBlock));
  if (!block.ok) return undefined;
  return {
    publicKey: vm.wgPublicKey,
    endpoint: vm.wgEndpoint,
    wgIp: vm.wgIp,
    vmBlock: block.value,
  };
};

// The config one VM gets: its own address, and every other VM of the same organization that can be a peer (FR-002).
export const meshConfigFor = (vm: VmRecord, all: ReadonlyArray<VmRecord>): string | undefined => {
  if (vm.wgIp === undefined) return undefined;
  const peers = all.flatMap((other) => {
    if (other.id === vm.id || other.orgId !== vm.orgId || other.state === "decommissioned")
      return [];
    const peer = peerOf(other);
    return peer === undefined ? [] : [peer];
  });
  return renderWireguardPeers({ wgIp: vm.wgIp, listenPort: MESH_PORT }, peers);
};

// Sends every live VM of the organization its config. A VM that refuses is logged; the others still get theirs.
export const applyMesh = (store: Store, orgId: string): Effect.Effect<void, never, AgentHub> =>
  Effect.gen(function* () {
    const all = yield* Effect.promise(() => store.vms.list());
    const members = all.filter((vm) => vm.orgId === orgId && vm.state !== "decommissioned");
    yield* Effect.forEach(
      members,
      (vm) =>
        Effect.gen(function* () {
          const config = meshConfigFor(vm, all);
          if (config === undefined) return;
          const send = yield* makeAgentTransport(vm.id);
          const reply = yield* send({ op: "wireguard.apply", config });
          if (!reply.ok)
            yield* Effect.logWarning(`wireguard.apply refused by VM ${vm.id}: ${reply.cause}`);
        }),
      { concurrency: 4, discard: true },
    );
  });
