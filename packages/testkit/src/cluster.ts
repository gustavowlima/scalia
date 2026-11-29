// In-memory cluster simulator: VMs and agents without real machines or networking.
// Used to test deploy, drain and reconnection logic. Time is injected, never Date.now.

import { canTransition, VmState } from "@scalia/domain";

// VM states and transitions come from the domain state machine (packages/domain/src/states.ts).
export type VmStatus = keyof typeof VmState;

// A VM silent for longer than this is classified as unreachable.
export const SILENCE_LIMIT_MS = 60_000;

export type ClusterErrorCode =
  | "duplicate_vm"
  | "unknown_vm"
  | "invalid_version"
  | "stale_version"
  | "conflicting_version"
  | "invalid_desired"
  | "disconnected"
  | "crashed"
  | "illegal_transition"
  | "decommissioned";

// Every refusal says what happened (cause) and what to do next (fix).
export class ClusterError extends Error {
  readonly code: ClusterErrorCode;
  override readonly cause: string;
  readonly fix: string;

  constructor(code: ClusterErrorCode, cause: string, fix: string) {
    super(`${code}: ${cause}. Fix: ${fix}`);
    this.name = "ClusterError";
    this.code = code;
    this.cause = cause;
    this.fix = fix;
  }
}

export interface DesiredRelease {
  readonly releaseId: string;
  readonly image: string;
  readonly count: number;
}

export interface DesiredState {
  readonly version: number;
  readonly replicas: ReadonlyArray<DesiredRelease>;
}

export interface Replica {
  readonly id: string;
  readonly releaseId: string;
  readonly image: string;
  readonly ip: string;
}

export interface VmSpec {
  readonly id: string;
  readonly roles: ReadonlyArray<string>;
  readonly kvm: boolean;
  readonly memMb: number;
  readonly cpu: number;
}

export interface VmView extends VmSpec {
  readonly state: VmStatus;
  readonly lastSeen: number;
  readonly connected: boolean;
  readonly crashed: boolean;
  readonly desiredVersion: number;
}

export type ApplyResult =
  | { readonly status: "applied"; readonly version: number }
  | { readonly status: "noop"; readonly version: number };

export interface ClusterOptions {
  // Clock in milliseconds. Defaults to a clock frozen at 0 so tests are deterministic.
  readonly now?: () => number;
}

interface SimVm {
  readonly spec: VmSpec;
  readonly ordinal: number;
  state: VmStatus;
  lastSeen: number;
  connected: boolean;
  crashed: boolean;
  desired: DesiredState | null;
  replicas: ReadonlyArray<Replica>;
  actualVersion: number;
}

export interface Cluster {
  addVm(spec: VmSpec): VmView;
  removeVm(id: string): void;
  vms(): ReadonlyArray<VmView>;
  applyDesired(vmId: string, desired: DesiredState): ApplyResult;
  reportActual(vmId: string): ReadonlyArray<Replica>;
  disconnect(vmId: string): void;
  reconnect(vmId: string): void;
  // Moves a VM through the lifecycle of packages/domain/src/states.ts; an illegal move throws illegal_transition.
  setState(vmId: string, to: VmStatus): void;
  // The replicas the VM's desired state asks for. Pure: unlike reportActual it changes no state.
  desiredReplicas(vmId: string): ReadonlyArray<Replica>;
  classify(now: number): ReadonlyArray<VmView>;
}

const transition = (vm: SimVm, to: VmStatus): void => {
  if (!canTransition(VmState, vm.state, to)) {
    throw new ClusterError(
      "illegal_transition",
      `VM ${vm.spec.id} cannot go from ${vm.state} to ${to}`,
      "check the VM lifecycle in packages/domain/src/states.ts before changing its state",
    );
  }
  vm.state = to;
};

const requireVm = (vms: ReadonlyMap<string, SimVm>, id: string): SimVm => {
  const vm = vms.get(id);
  if (!vm) {
    throw new ClusterError(
      "unknown_vm",
      `no VM with id ${id} in the simulator`,
      "add it with addVm() before using it",
    );
  }
  return vm;
};

const validateDesired = (desired: DesiredState): void => {
  if (!Number.isInteger(desired.version) || desired.version < 1) {
    throw new ClusterError(
      "invalid_version",
      `version ${desired.version} is not a positive integer`,
      "send versions 1, 2, 3... that increase with every desired state",
    );
  }
  for (const release of desired.replicas) {
    if (!Number.isInteger(release.count) || release.count < 1) {
      throw new ClusterError(
        "invalid_desired",
        `release ${release.releaseId} has count ${release.count}`,
        "use an integer count of at least 1 (domain rule: replicas >= 1)",
      );
    }
  }
};

// Same content under the same version is an idempotent re-apply; different content is a conflict.
const sameContent = (a: DesiredState, b: DesiredState): boolean =>
  JSON.stringify(a.replicas) === JSON.stringify(b.replicas);

const expand = (vm: SimVm, desired: DesiredState): ReadonlyArray<Replica> =>
  desired.replicas.flatMap((release) =>
    Array.from({ length: release.count }, (_, index) => ({
      id: `${vm.spec.id}-${release.releaseId}-${index + 1}`,
      releaseId: release.releaseId,
      image: release.image,
      ip: `10.0.${vm.ordinal}.${index + 1}`,
    })),
  );

const view = (vm: SimVm): VmView => ({
  ...vm.spec,
  state: vm.state,
  lastSeen: vm.lastSeen,
  connected: vm.connected,
  crashed: vm.crashed,
  desiredVersion: vm.desired?.version ?? 0,
});

export const createCluster = (options: ClusterOptions = {}): Cluster => {
  const now = options.now ?? (() => 0);
  const vms = new Map<string, SimVm>();

  const addVm = (spec: VmSpec): VmView => {
    if (vms.has(spec.id)) {
      throw new ClusterError(
        "duplicate_vm",
        `a VM with id ${spec.id} already exists`,
        "use a new id, or remove the old VM first",
      );
    }
    const vm: SimVm = {
      spec,
      ordinal: vms.size + 1,
      state: "registering",
      lastSeen: now(),
      connected: true,
      crashed: false,
      desired: null,
      replicas: [],
      actualVersion: 0,
    };
    vms.set(spec.id, vm);
    return view(vm);
  };

  const removeVm = (id: string): void => {
    // A crash keeps the record: the VM is silent, not decommissioned.
    requireVm(vms, id).crashed = true;
  };

  const applyDesired = (vmId: string, desired: DesiredState): ApplyResult => {
    const vm = requireVm(vms, vmId);
    validateDesired(desired);
    const stored = vm.desired;
    if (stored === null || desired.version > stored.version) {
      vm.desired = desired;
      return { status: "applied", version: desired.version };
    }
    if (desired.version < stored.version) {
      throw new ClusterError(
        "stale_version",
        `version ${desired.version} is older than stored version ${stored.version} for ${vmId}`,
        `send a version greater than ${stored.version}`,
      );
    }
    if (sameContent(stored, desired)) {
      return { status: "noop", version: stored.version };
    }
    throw new ClusterError(
      "conflicting_version",
      `version ${desired.version} for ${vmId} was already applied with different content`,
      `bump the version above ${stored.version} for any new desired state`,
    );
  };

  const reportActual = (vmId: string): ReadonlyArray<Replica> => {
    const vm = requireVm(vms, vmId);
    // Checked first: a decommissioned VM's connection is refused whatever else it is doing.
    if (vm.state === "decommissioned") {
      throw new ClusterError(
        "decommissioned",
        `VM ${vmId} is decommissioned and its connection is refused`,
        "a decommissioned VM cannot reconnect; register a new VM under a new id",
      );
    }
    if (vm.crashed) {
      throw new ClusterError(
        "crashed",
        `VM ${vmId} crashed and no longer answers`,
        "the crash is simulated; create a new VM with addVm() under a new id",
      );
    }
    if (!vm.connected) {
      throw new ClusterError(
        "disconnected",
        `VM ${vmId} is partitioned from the panel`,
        "call reconnect(vmId) to restore the network path",
      );
    }
    if (vm.desired !== null && vm.actualVersion !== vm.desired.version) {
      vm.replicas = expand(vm, vm.desired);
      vm.actualVersion = vm.desired.version;
    }
    if (vm.state === "registering" || vm.state === "unreachable") {
      transition(vm, "ready");
    }
    vm.lastSeen = now();
    return vm.replicas;
  };

  const disconnect = (vmId: string): void => {
    requireVm(vms, vmId).connected = false;
  };

  const reconnect = (vmId: string): void => {
    requireVm(vms, vmId).connected = true;
  };

  const setState = (vmId: string, to: VmStatus): void => {
    transition(requireVm(vms, vmId), to);
  };

  const desiredReplicas = (vmId: string): ReadonlyArray<Replica> => {
    const vm = requireVm(vms, vmId);
    return vm.desired === null ? [] : expand(vm, vm.desired);
  };

  const classify = (at: number): ReadonlyArray<VmView> => {
    for (const vm of vms.values()) {
      const silent = at - vm.lastSeen > SILENCE_LIMIT_MS;
      if (silent && vm.state === "ready") {
        transition(vm, "unreachable");
      }
    }
    return [...vms.values()].map(view);
  };

  return {
    addVm,
    removeVm,
    vms: () => [...vms.values()].map(view),
    applyDesired,
    reportActual,
    disconnect,
    reconnect,
    setState,
    desiredReplicas,
    classify,
  };
};
