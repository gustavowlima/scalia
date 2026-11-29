// The firewall ruleset of one VM, built from the replicas on it and the VMs of the mesh (spec vm-firewall-ruleset, FR-001,
// FR-002, FR-004, FR-009). Pure: the database reads and the send are in deploy/vm-firewall.ts. The text is the renderer's
// (network/policy.ts renderNftables), so the ingress rule and the edge set are the ones the isolation test checks.
import type { Result } from "@/network/ipam";
import { pairBridgeName } from "@/network/pair-bridge";
import { type PairSet, renderNftables } from "@/network/policy";

// A replica recorded on a VM. `live` is true while it is placed or running; a stopped one is not in the ruleset.
export type FirewallReplica = {
  readonly vmId: string;
  readonly envId: string;
  readonly ip: string;
  // The declared port of its service (service.port), or null when the service declares none.
  readonly port: number | null;
  readonly live: boolean;
};

// A VM of the mesh. Only a VM with the edge role and a recorded WireGuard address is an edge (FR-009).
export type FirewallVm = {
  readonly id: string;
  readonly roles: ReadonlyArray<string>;
  readonly wgIp: string | null;
};

// The pair set name of an environment: the environment id without dashes, so the name is a valid nftables identifier.
const setName = (envId: string): string => `pair_${envId.replace(/-/g, "")}`;

const unique = <T extends string | number>(values: ReadonlyArray<T>): Array<T> =>
  [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

export const vmRuleset = (
  vmId: string,
  replicas: ReadonlyArray<FirewallReplica>,
  vms: ReadonlyArray<FirewallVm>,
): Result<string> => {
  const live = replicas.filter((replica) => replica.vmId === vmId && replica.live);
  const byEnv = new Map<string, Array<FirewallReplica>>();
  for (const replica of live)
    byEnv.set(replica.envId, [...(byEnv.get(replica.envId) ?? []), replica]);

  const pairs: Array<PairSet> = [...byEnv.entries()].map(([envId, members]) => {
    const ports = unique(members.flatMap((member) => (member.port === null ? [] : [member.port])));
    return {
      name: setName(envId),
      bridge: pairBridgeName(envId),
      addresses: unique(members.map((member) => member.ip)),
      ...(ports.length > 0 ? { ingress: ports } : {}),
    };
  });
  const edges = unique(
    vms.flatMap((vm) => (vm.roles.includes("edge") && vm.wgIp !== null ? [vm.wgIp] : [])),
  );
  try {
    return { ok: true, value: renderNftables(pairs, edges) };
  } catch (error) {
    return {
      ok: false,
      cause: `the ruleset of VM ${vmId} is invalid: ${error instanceof Error ? error.message : String(error)}`,
      fix: "Check the replica addresses, the declared ports and the bridge names of the VM named above",
    };
  }
};
