import { expect, test } from "bun:test";
import { planDrain } from "@/vms/drain";

const workers = [
  { id: "vm-1", roles: ["worker", "draining"] },
  { id: "vm-2", roles: ["worker"] },
  { id: "vm-3", roles: ["worker"] },
];

test("replicas leave the draining VM round-robin and never land on it", () => {
  const replicas = [
    { id: "r1", vmId: "vm-1" },
    { id: "r2", vmId: "vm-2" },
    { id: "r3", vmId: "vm-1" },
  ];
  expect(planDrain(replicas, workers, 2)).toEqual({
    ok: true,
    value: [
      { replicaId: "r1", targetVmId: "vm-2" },
      { replicaId: "r3", targetVmId: "vm-3" },
    ],
  });
});

test("the drain is refused when fewer replicas than minAvailable are running", () => {
  const replicas = [{ id: "r1", vmId: "vm-1" }];
  const result = planDrain(replicas, workers, 2);
  expect(result.ok).toBe(false);
});

test("the drain is refused when no VM outside the drain set exists", () => {
  const replicas = [{ id: "r1", vmId: "vm-1" }];
  const onlyDraining = [{ id: "vm-1", roles: ["worker", "draining"] }];
  expect(planDrain(replicas, onlyDraining, 1).ok).toBe(false);
});

test("a VM with no replicas drains with no moves", () => {
  expect(planDrain([{ id: "r2", vmId: "vm-2" }], workers, 1)).toEqual({ ok: true, value: [] });
});

// Bug drain-non-worker-target: every VM outside the drain set was a target, so on the OrbStack cluster a drained replica
// started on the edge VM. Only worker VMs take replicas, as the scheduler places them.
test("a drain moves replicas only to worker VMs, never to an edge or control VM", () => {
  const mixed = [
    { id: "vm-1", roles: ["worker", "draining"] },
    { id: "vm-edge", roles: ["edge"] },
    { id: "vm-control", roles: ["control"] },
    { id: "vm-2", roles: ["worker"] },
  ];
  const replicas = [
    { id: "r1", vmId: "vm-1" },
    { id: "r2", vmId: "vm-1" },
  ];
  expect(planDrain(replicas, mixed, 0)).toEqual({
    ok: true,
    value: [
      { replicaId: "r1", targetVmId: "vm-2" },
      { replicaId: "r2", targetVmId: "vm-2" },
    ],
  });
});
