// Address plan from ADR-023: VMs use 10.200.0.0/16 (WireGuard); replicas use 10.96.0.0/12.
// Each VM gets a /22 block; each (project, environment) on it gets a /27; 30 replica hosts per /27.

export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly cause: string; readonly fix: string };

const toInt = (ip: string): number =>
  ip.split(".").reduce((acc, octet) => acc * 256 + Number(octet), 0);
const toIp = (n: number): string =>
  [24, 16, 8, 0].map((shift) => Math.floor(n / 2 ** shift) % 256).join(".");

const VM_WG_BASE = toInt("10.200.0.0");
const REPLICA_BASE = toInt("10.96.0.0");
const VM_BLOCKS = 1024; // /12 split into /22
const PAIRS_PER_VM = 32; // /22 split into /27
const MAX_VM_WG_INDEX = 65534;

export const vmWgIp = (index: number): Result<string> =>
  Number.isInteger(index) && index >= 1 && index <= MAX_VM_WG_INDEX
    ? { ok: true, value: toIp(VM_WG_BASE + index) }
    : {
        ok: false,
        cause: `VM index ${index} is outside 1..${MAX_VM_WG_INDEX}`,
        fix: "Allocate a VM index in range",
      };

export const vmBlock = (index: number): Result<string> =>
  Number.isInteger(index) && index >= 0 && index < VM_BLOCKS
    ? { ok: true, value: `${toIp(REPLICA_BASE + index * 1024)}/22` }
    : {
        ok: false,
        cause: `VM block index ${index} is outside 0..${VM_BLOCKS - 1}`,
        fix: "Use a VM block index in range",
      };

export const pairSubnet = (vmBlockIndex: number, pairIndex: number): Result<string> => {
  const block = vmBlock(vmBlockIndex);
  if (!block.ok) return block;
  if (!Number.isInteger(pairIndex) || pairIndex < 0 || pairIndex >= PAIRS_PER_VM) {
    return {
      ok: false,
      cause: `pair index ${pairIndex} is outside 0..${PAIRS_PER_VM - 1}`,
      fix: "A VM supports 32 project/environment pairs",
    };
  }
  return { ok: true, value: `${toIp(REPLICA_BASE + vmBlockIndex * 1024 + pairIndex * 32)}/27` };
};

// Hosts .2 to .31 are replicas; .0 is the network and .1 is the bridge gateway.
export const replicaIp = (subnet: string, host: number): Result<string> => {
  const base = toInt(subnet.split("/")[0] ?? "");
  if (!Number.isInteger(host) || host < 2 || host > 31) {
    return {
      ok: false,
      cause: `replica host ${host} is outside 2..31`,
      fix: "A pair supports 30 replicas per VM",
    };
  }
  return { ok: true, value: toIp(base + host) };
};
