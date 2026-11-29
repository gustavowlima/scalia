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
export const VM_BLOCKS = 1024; // /12 split into /22
export const PAIRS_PER_VM = 32; // /22 split into /27
const MAX_VM_WG_INDEX = 65534;

export const vmWgIp = (index: number): Result<string> =>
  Number.isInteger(index) && index >= 1 && index <= MAX_VM_WG_INDEX
    ? { ok: true, value: toIp(VM_WG_BASE + index) }
    : {
        ok: false,
        cause: `VM index ${index} is outside 1..${MAX_VM_WG_INDEX}`,
        fix: "Allocate a VM index in range",
      };

// The WireGuard address of the next VM: the first free index in 1..MAX_VM_WG_INDEX among the addresses already held. Addresses
// outside the VM range are not counted. Refused with a cause when every index is held.
export const nextVmWgIp = (held: ReadonlyArray<string>): Result<string> => {
  const taken = held
    .map((ip) => toInt(ip) - VM_WG_BASE)
    .filter((index) => index >= 1 && index <= MAX_VM_WG_INDEX)
    .map((index) => index - 1);
  const free = firstFreeIndex(taken, MAX_VM_WG_INDEX);
  if (free === undefined)
    return {
      ok: false,
      cause: `all ${MAX_VM_WG_INDEX} VM WireGuard addresses are taken`,
      fix: "Remove a VM that is no longer used, then register this one again",
    };
  return vmWgIp(free + 1);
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

// The bridge gateway of a pair (spec 004, FR-002): host .1 of the pair subnet, with the subnet's prefix. Pure.
export const pairGateway = (subnet: string): Result<string> => {
  const [network, prefix] = subnet.split("/");
  const base = toInt(network ?? "");
  if (prefix === undefined || !/^\d{1,2}$/.test(prefix))
    return {
      ok: false,
      cause: `pair subnet "${subnet}" has no prefix length`,
      fix: "Compute the pair subnet with pairSubnet, which always returns a /27",
    };
  return { ok: true, value: `${toIp(base + 1)}/${prefix}` };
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

// The first index in 0..limit-1 that no record holds: the environment's pair index on a VM's block, or a VM's replica block.
// Undefined when every index is held, so the caller refuses with its cause and fix.
export const firstFreeIndex = (held: ReadonlyArray<number>, limit: number): number | undefined => {
  const taken = new Set(held);
  for (let index = 0; index < limit; index++) if (!taken.has(index)) return index;
  return undefined;
};
