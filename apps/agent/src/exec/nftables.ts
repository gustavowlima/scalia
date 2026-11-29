// Atomic firewall and bridge plans (T050, ADR-023). The whole ruleset is one file loaded by one `nft -f`: nftables runs
// a file as one transaction, so a ruleset that fails to parse changes nothing, and a half-applied table cannot exist.
// Each apply replaces the table whole, so no rule from an older ruleset survives it.

import type { AgentOperation } from "@scalia/contracts";
import type { Plan } from "@/exec/plan";

const TABLE = "inet scalia";
// In agent-exec's state directory (root, 0700, on disk): scalia-nftables.service loads it at boot, before the network, so the
// isolation holds after a reboot with the panel off (bug nftables-lost-on-reboot; /run is a tmpfs).
const RULESET_FILE = "/var/lib/scalia-exec/nftables.nft";
const OLD_TABLE_LINE = /^delete table inet scalia\n/;

// Pure. `add table` first makes the delete valid when the table does not exist yet, and the delete plus the new
// definition are one transaction, so the replacement is all or nothing.
export const planNftables = (ruleset: string): Plan => {
  const body = ruleset.replace(OLD_TABLE_LINE, "");
  return {
    files: [
      {
        path: RULESET_FILE,
        contents: `add table ${TABLE}\ndelete table ${TABLE}\n${body}`,
      },
    ],
    commands: [["nft", "-f", RULESET_FILE]],
  };
};

// The network address of an IPv4 address with its prefix: 10.96.0.33/27 is in 10.96.0.32/27.
const subnetOf = (address: string): string => {
  const [ip = "", prefixText = "32"] = address.split("/");
  const prefix = Number(prefixText);
  const [a = 0, b = 0, c = 0, d = 0] = ip.split(".").map(Number);
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const network = ((((a << 24) | (b << 16) | (c << 8) | d) >>> 0) & mask) >>> 0;
  return `${(network >>> 24) & 255}.${(network >>> 16) & 255}.${(network >>> 8) & 255}.${network & 255}/${prefix}`;
};

// Pure. A per-project bridge is a Podman network: a replica unit names it with Quadlet's Network=, and Quadlet resolves that
// name as a Podman network. Podman creates the bridge device with the network, on the first replica that joins it. Creating
// the network is the desired state, so an existing one is success (see firstMayExist). The subnet and gateway come from the
// pair's address; the MTU is the pair's.
export const planBridge = (op: Extract<AgentOperation, { readonly op: "bridge.apply" }>): Plan => {
  const gateway = op.address.split("/")[0] ?? op.address;
  return {
    files: [],
    commands: [
      [
        "podman",
        "network",
        "create",
        "--driver",
        "bridge",
        "--interface-name",
        op.name,
        "--subnet",
        subnetOf(op.address),
        "--gateway",
        gateway,
        "--opt",
        `mtu=${op.mtu}`,
        // The pair's resolver is the agent (T051), on the gateway's port 53: podman's own DNS would hold that port.
        "--disable-dns",
        op.name,
      ],
    ],
    firstMayExist: true,
  };
};
