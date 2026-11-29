import { isolatesFromScheduling, type VmStateName } from "@/vms/state";

// Places replicas on VMs (RF-23): role, capability, free resources, and spread across VMs first.
// A VM in a state that isolates it from scheduling (drift, cordoned, draining, ...) never gets a replica (RF-53).
export type VmSlot = {
  readonly id: string;
  readonly roles: ReadonlyArray<string>;
  readonly kvm: boolean;
  readonly freeMemMb: number;
  readonly freeCpu: number;
  readonly state: VmStateName;
};

export type PlacementRequest = {
  readonly replicas: number;
  readonly memMb: number;
  readonly cpu: number;
  readonly needsKvm: boolean;
  readonly usedVmIds?: ReadonlyArray<string>;
};

export type PlacementResult =
  | { readonly ok: true; readonly vmIds: ReadonlyArray<string> }
  | { readonly ok: false; readonly cause: string; readonly fix: string };

export const place = (vms: ReadonlyArray<VmSlot>, req: PlacementRequest): PlacementResult => {
  const free = vms.map((vm) => ({ ...vm }));
  // How many replicas of the service each VM holds: the spread goes to the fewest first (bug placement-stacks-replicas).
  const used = new Map<string, number>();
  const hold = (id: string) => used.set(id, (used.get(id) ?? 0) + 1);
  for (const id of req.usedVmIds ?? []) hold(id);
  const held = (id: string) => used.get(id) ?? 0;
  const vmIds: Array<string> = [];
  for (let n = 0; n < req.replicas; n++) {
    const candidates = free
      .filter((vm) => vm.roles.includes("worker") && (!req.needsKvm || vm.kvm))
      .filter((vm) => !isolatesFromScheduling(vm.state))
      .filter((vm) => vm.freeMemMb >= req.memMb && vm.freeCpu >= req.cpu)
      .sort((a, b) => held(a.id) - held(b.id) || b.freeMemMb - a.freeMemMb);
    const chosen = candidates[0];
    if (!chosen) {
      return {
        ok: false,
        cause: `no VM can host replica ${n + 1} of ${req.replicas}`,
        fix: "Add a worker VM with free capacity, or lower the replica count or class",
      };
    }
    chosen.freeMemMb -= req.memMb;
    chosen.freeCpu -= req.cpu;
    hold(chosen.id);
    vmIds.push(chosen.id);
  }
  return { ok: true, vmIds };
};
