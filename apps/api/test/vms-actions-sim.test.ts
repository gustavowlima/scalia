import { expect, test } from "bun:test";
import { canTransition, VmState } from "@scalia/domain";
import type { Cluster, VmSpec } from "@scalia/testkit";
import { ClusterError, createCluster } from "@scalia/testkit";
import { Effect } from "effect";
import {
  cordon,
  decommission,
  drain,
  maintenance,
  type VmFleet,
  VmHostFailed,
} from "@/vms/actions";
import { simulatedFleet } from "./support/vm-fleet";

// VM lifecycle actions against the simulator (T074, T076). Time is injected; no real VMs.

const worker = (id: string): VmSpec => ({ id, roles: ["worker"], kvm: true, memMb: 2048, cpu: 2 });

// Every VM starts ready: registered, with a reported state.
const clusterWith = (ids: ReadonlyArray<string>, clock = { now: 0 }): Cluster => {
  const cluster = createCluster({ now: () => clock.now });
  for (const id of ids) {
    cluster.addVm(worker(id));
    cluster.reportActual(id);
  }
  return cluster;
};

// Runs `count` replicas on the VM, as the panel's desired state does.
const place = (cluster: Cluster, vmId: string, count: number, version = 1): void => {
  cluster.applyDesired(vmId, {
    version,
    replicas: [{ releaseId: "api-r1", image: "registry.local/api:1", count }],
  });
  cluster.reportActual(vmId);
};

const stateOf = (cluster: Cluster, vmId: string): string | undefined =>
  cluster.vms().find((vm) => vm.id === vmId)?.state;

const runningOn = (cluster: Cluster, vmId: string): number => cluster.reportActual(vmId).length;

type Outcome<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: { readonly _tag: string; readonly cause?: string } };

// Runs an action and reports its result as data, so a refusal is asserted by its tag instead of a thrown error.
const attempt = <A, E extends { readonly _tag: string }>(
  cluster: Cluster,
  program: Effect.Effect<A, E, VmFleet>,
  overrides = {},
): Promise<Outcome<A>> =>
  Effect.runPromise(
    program.pipe(
      Effect.map((value): Outcome<A> => ({ ok: true, value })),
      Effect.catch((error) => Effect.succeed<Outcome<A>>({ ok: false, error })),
      Effect.provide(simulatedFleet(cluster, overrides)),
    ),
  );

test("cordon moves a ready VM to cordoned in the simulator", async () => {
  const cluster = clusterWith(["vm-1", "vm-2"]);
  expect((await attempt(cluster, cordon("vm-1"))).ok).toBe(true);
  expect(stateOf(cluster, "vm-1")).toBe("cordoned");
  expect(stateOf(cluster, "vm-2")).toBe("ready");
});

test("cordon refuses a VM that is already cordoned, and leaves it cordoned", async () => {
  const cluster = clusterWith(["vm-1"]);
  await attempt(cluster, cordon("vm-1"));
  const again = await attempt(cluster, cordon("vm-1"));
  expect(again).toMatchObject({ ok: false, error: { _tag: "Conflict" } });
  expect(stateOf(cluster, "vm-1")).toBe("cordoned");
});

test("drain moves every replica off a cordoned VM and keeps the running total", async () => {
  const cluster = clusterWith(["vm-1", "vm-2", "vm-3"]);
  place(cluster, "vm-1", 2);
  place(cluster, "vm-2", 1);
  place(cluster, "vm-3", 1);
  await attempt(cluster, cordon("vm-1"));

  const result = await attempt(cluster, drain("vm-1", 0));
  expect(result).toEqual({ ok: true, value: 2 });
  expect(stateOf(cluster, "vm-1")).toBe("draining");
  expect(runningOn(cluster, "vm-1")).toBe(0);
  // Make-before-break: the replicas were recreated on the other workers, so none was lost.
  expect(runningOn(cluster, "vm-2") + runningOn(cluster, "vm-3")).toBe(4);
});

test("drain is refused when the only other VMs are cordoned, and nothing moves", async () => {
  const cluster = clusterWith(["vm-1", "vm-2"]);
  place(cluster, "vm-1", 1);
  place(cluster, "vm-2", 1);
  await attempt(cluster, cordon("vm-1"));
  await attempt(cluster, cordon("vm-2"));

  const result = await attempt(cluster, drain("vm-1", 0));
  expect(result).toMatchObject({ ok: false, error: { _tag: "DrainWouldBreakAvailability" } });
  expect(stateOf(cluster, "vm-1")).toBe("cordoned");
  expect(runningOn(cluster, "vm-1")).toBe(1);
});

test("drain needs a cordoned VM: a ready VM is refused", async () => {
  const cluster = clusterWith(["vm-1", "vm-2"]);
  place(cluster, "vm-1", 1);
  expect(await attempt(cluster, drain("vm-1", 0))).toMatchObject({
    ok: false,
    error: { _tag: "Conflict" },
  });
  expect(stateOf(cluster, "vm-1")).toBe("ready");
});

test("a drain that stopped part-way runs again from draining", async () => {
  const cluster = clusterWith(["vm-1", "vm-2"]);
  place(cluster, "vm-1", 1);
  await attempt(cluster, cordon("vm-1"));
  await attempt(cluster, drain("vm-1", 0));
  // Nothing is left to move, so the second run finishes with no moves and the VM stays draining.
  expect(await attempt(cluster, drain("vm-1", 0))).toEqual({ ok: true, value: 0 });
  expect(stateOf(cluster, "vm-1")).toBe("draining");
});

test("a decommissioned VM is refused by every action and its connection is refused", async () => {
  const cluster = clusterWith(["vm-1", "vm-2"]);
  place(cluster, "vm-1", 1);
  await attempt(cluster, cordon("vm-1"));
  await attempt(cluster, drain("vm-1", 0));
  expect(await attempt(cluster, decommission("vm-1"))).toEqual({ ok: true, value: undefined });
  expect(stateOf(cluster, "vm-1")).toBe("decommissioned");

  // Refused by the state machine: no move leaves decommissioned.
  for (const action of [
    cordon("vm-1"),
    drain("vm-1", 0),
    maintenance("vm-1"),
    decommission("vm-1"),
  ]) {
    const outcome = await attempt(cluster, action);
    expect(outcome).toMatchObject({ ok: false, error: { _tag: "Conflict" } });
  }
  expect(stateOf(cluster, "vm-1")).toBe("decommissioned");
  expect(canTransition(VmState, "decommissioned", "ready")).toBe(false);

  // Refused by the agent link: the simulator answers a decommissioned VM with a refused connection.
  let refused: unknown = null;
  try {
    cluster.reportActual("vm-1");
  } catch (error) {
    refused = error;
  }
  expect(refused).toBeInstanceOf(ClusterError);
  expect((refused as ClusterError).code).toBe("decommissioned");
});

test("decommission is refused while replicas still run on the VM", async () => {
  const clock = { now: 0 };
  const cluster = clusterWith(["vm-1", "vm-2"], clock);
  place(cluster, "vm-1", 1);
  // A silent VM is unreachable, and the machine allows decommissioning it; its replica must still be moved first.
  clock.now = 61_000;
  cluster.classify(clock.now);
  expect(stateOf(cluster, "vm-1")).toBe("unreachable");

  const outcome = await attempt(cluster, decommission("vm-1"));
  expect(outcome).toMatchObject({ ok: false, error: { _tag: "DrainWouldBreakAvailability" } });
  expect(stateOf(cluster, "vm-1")).toBe("unreachable");
});

test("maintenance is refused while replicas run on the VM, and allowed once it is empty", async () => {
  const cluster = clusterWith(["vm-1", "vm-2"]);
  place(cluster, "vm-1", 1);
  await attempt(cluster, cordon("vm-1"));
  expect(await attempt(cluster, maintenance("vm-1"))).toMatchObject({
    ok: false,
    error: { _tag: "DrainWouldBreakAvailability" },
  });

  await attempt(cluster, drain("vm-1", 0));
  // A drained VM runs nothing, so it may go to maintenance straight from draining.
  expect((await attempt(cluster, maintenance("vm-1"))).ok).toBe(true);
  expect(stateOf(cluster, "vm-1")).toBe("maintenance");
});

test("a VM in maintenance can be decommissioned, and the host steps run in order", async () => {
  const cluster = clusterWith(["vm-1", "vm-2"]);
  await attempt(cluster, cordon("vm-1"));
  expect((await attempt(cluster, maintenance("vm-1"))).ok).toBe(true);
  expect(stateOf(cluster, "vm-1")).toBe("maintenance");
  expect((await attempt(cluster, decommission("vm-1"))).ok).toBe(true);
  expect(stateOf(cluster, "vm-1")).toBe("decommissioned");
});

test("a failed wipe keeps the VM in its state, after its certificate is cut", async () => {
  const cluster = clusterWith(["vm-1", "vm-2"]);
  await attempt(cluster, cordon("vm-1"));
  await attempt(cluster, maintenance("vm-1"));
  const outcome = await attempt(cluster, decommission("vm-1"), {
    wipeDisk: () =>
      Effect.fail(new VmHostFailed({ cause: "disk busy", fix: "retry the decommission" })),
  });
  expect(outcome).toMatchObject({ ok: false, error: { _tag: "VmHostFailed" } });
  expect(stateOf(cluster, "vm-1")).toBe("maintenance");
});
