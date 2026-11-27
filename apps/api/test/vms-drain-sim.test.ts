import { expect, test } from "bun:test";
import type { Cluster, DesiredState, VmSpec } from "@scalia/testkit";
import { createCluster, SILENCE_LIMIT_MS } from "@scalia/testkit";
import type { Move, ReplicaRef, WorkerVm } from "@/vms/drain";
import { planDrain } from "@/vms/drain";

// Drain against the in-memory cluster simulator (T074, T076). Time is injected; no real VMs.

const MIN_AVAILABLE = 2;
const RELEASE_ID = "api-r1";
const IMAGE = "registry.local/api:1";

const worker = (id: string, draining = false): VmSpec => ({
  id,
  roles: draining ? ["worker", "draining"] : ["worker"],
  kvm: true,
  memMb: 2048,
  cpu: 2,
});

// The simulator rejects a release with count 0, so an empty VM sends no releases at all.
const desiredFor = (version: number, count: number): DesiredState => ({
  version,
  replicas: count === 0 ? [] : [{ releaseId: RELEASE_ID, image: IMAGE, count }],
});

const runningByVm = (cluster: Cluster): Map<string, number> =>
  new Map(cluster.vms().map((vm) => [vm.id, cluster.reportActual(vm.id).length]));

const runningTotal = (cluster: Cluster): number =>
  [...runningByVm(cluster).values()].reduce((sum, count) => sum + count, 0);

const replicaRefs = (cluster: Cluster): ReplicaRef[] =>
  cluster
    .vms()
    .flatMap((vm) =>
      cluster.reportActual(vm.id).map((replica) => ({ id: replica.id, vmId: vm.id })),
    );

const workerVms = (cluster: Cluster): WorkerVm[] =>
  cluster.vms().map((vm) => ({ id: vm.id, roles: vm.roles }));

test("draining one of three VMs keeps at least minAvailable replicas running at every step", () => {
  const now = 0;
  const cluster = createCluster({ now: () => now });
  cluster.addVm(worker("vm-1", true));
  cluster.addVm(worker("vm-2"));
  cluster.addVm(worker("vm-3"));

  // One simulator version per step; the global counter keeps each VM's versions increasing.
  let version = 0;
  const counts = new Map<string, number>();
  const apply = (vmId: string, count: number): void => {
    version += 1;
    cluster.applyDesired(vmId, desiredFor(version, count));
    counts.set(vmId, count);
  };

  apply("vm-1", 1);
  apply("vm-2", 1);
  apply("vm-3", 1);
  expect(runningTotal(cluster)).toBe(3);

  const running: number[] = [];
  const checkAvailable = (): void => {
    const total = runningTotal(cluster);
    running.push(total);
    expect(total).toBeGreaterThanOrEqual(MIN_AVAILABLE);
  };

  const refs = replicaRefs(cluster);
  const homeOf = new Map(refs.map((ref) => [ref.id, ref.vmId]));
  const plan = planDrain(refs, workerVms(cluster), MIN_AVAILABLE);
  expect(plan.ok).toBe(true);
  const moves: ReadonlyArray<Move> = plan.ok ? plan.value : [];
  expect(moves.map((move) => move.targetVmId)).toEqual(["vm-2"]);

  for (const move of moves) {
    const source = homeOf.get(move.replicaId);
    if (source === undefined) throw new Error(`planned replica ${move.replicaId} is not running`);
    // Make-before-break: the copy is created on its target before the source copy is removed.
    apply(move.targetVmId, (counts.get(move.targetVmId) ?? 0) + 1);
    checkAvailable();
    apply(source, (counts.get(source) ?? 0) - 1);
    checkAvailable();
  }

  expect(running).toEqual([4, 3]);
  expect(cluster.reportActual("vm-1")).toEqual([]);
  expect(runningByVm(cluster)).toEqual(
    new Map([
      ["vm-1", 0],
      ["vm-2", 2],
      ["vm-3", 1],
    ]),
  );
});

test("a drain is refused when no worker outside the drain set is left, and the simulator is unchanged", () => {
  const cluster = createCluster({ now: () => 0 });
  cluster.addVm(worker("vm-1", true));
  cluster.addVm(worker("vm-2", true));
  cluster.applyDesired("vm-1", desiredFor(1, 2));
  cluster.applyDesired("vm-2", desiredFor(2, 1));
  const before = runningByVm(cluster);
  expect(runningTotal(cluster)).toBe(3);

  const result = planDrain(replicaRefs(cluster), workerVms(cluster), MIN_AVAILABLE);
  expect(result).toEqual({
    ok: false,
    cause: "no worker VM outside the drain set can take the replicas",
    fix: "Add a worker VM, or cancel the drain",
  });
  expect(runningByVm(cluster)).toEqual(before);
});

test("a drain is refused when fewer replicas run than minAvailable, and the simulator is unchanged", () => {
  const cluster = createCluster({ now: () => 0 });
  cluster.addVm(worker("vm-1", true));
  cluster.addVm(worker("vm-2"));
  cluster.addVm(worker("vm-3"));
  cluster.applyDesired("vm-1", desiredFor(1, 1));
  cluster.applyDesired("vm-2", desiredFor(2, 1));
  cluster.applyDesired("vm-3", desiredFor(3, 1));
  const before = runningByVm(cluster);
  expect(runningTotal(cluster)).toBe(3);

  const result = planDrain(replicaRefs(cluster), workerVms(cluster), 4);
  expect(result).toEqual({
    ok: false,
    cause: "3 replicas are running, minAvailable is 4",
    fix: "Wait until enough replicas are running before draining this VM",
  });
  expect(runningByVm(cluster)).toEqual(before);
});

test("a VM silent for more than 60 s is classified unreachable on the injected clock", () => {
  let now = 0;
  const cluster = createCluster({ now: () => now });
  cluster.addVm(worker("vm-1"));
  cluster.reportActual("vm-1");

  now = SILENCE_LIMIT_MS;
  const atLimit = cluster.classify(now).find((vm) => vm.id === "vm-1");
  expect(atLimit?.state).toBe("ready");

  now = SILENCE_LIMIT_MS + 1;
  const pastLimit = cluster.classify(now).find((vm) => vm.id === "vm-1");
  expect(pastLimit?.state).toBe("unreachable");
});
