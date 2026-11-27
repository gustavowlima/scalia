import { expect, test } from "bun:test";
import { place } from "@/scheduler/schedule";

const vms = [
  {
    id: "vm-a",
    roles: ["worker"],
    kvm: false,
    freeMemMb: 1024,
    freeCpu: 2,
    state: "ready" as const,
  },
  {
    id: "vm-b",
    roles: ["worker"],
    kvm: false,
    freeMemMb: 512,
    freeCpu: 2,
    state: "ready" as const,
  },
  {
    id: "vm-c",
    roles: ["control"],
    kvm: false,
    freeMemMb: 4096,
    freeCpu: 8,
    state: "ready" as const,
  },
];

test("a VM in drift or cordoned gets no replica, even with room to spare", () => {
  const roomy = { roles: ["worker"], kvm: false, freeMemMb: 8192, freeCpu: 8 };
  const pool = [
    { ...roomy, id: "vm-drift", state: "drift" as const },
    { ...roomy, id: "vm-cordoned", state: "cordoned" as const },
    { ...roomy, id: "vm-ready", state: "ready" as const },
  ];
  expect(place(pool, { replicas: 1, memMb: 128, cpu: 1, needsKvm: false })).toEqual({
    ok: true,
    vmIds: ["vm-ready"],
  });
  // The only schedulable VM takes both replicas: the isolated ones never appear.
  expect(place(pool, { replicas: 2, memMb: 128, cpu: 1, needsKvm: false })).toEqual({
    ok: true,
    vmIds: ["vm-ready", "vm-ready"],
  });
});

test("replicas spread across worker VMs before stacking", () => {
  const result = place(vms, { replicas: 2, memMb: 256, cpu: 1, needsKvm: false });
  expect(result).toEqual({ ok: true, vmIds: ["vm-a", "vm-b"] });
});

test("control VMs never receive app replicas", () => {
  const result = place(vms, { replicas: 3, memMb: 128, cpu: 1, needsKvm: false });
  expect(result.ok && result.vmIds.includes("vm-c")).toBe(false);
});

test("missing capacity is an explained error", () => {
  const result = place(vms, { replicas: 1, memMb: 4096, cpu: 1, needsKvm: false });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.fix.length).toBeGreaterThan(0);
});

test("microvm needs a KVM-capable VM", () => {
  expect(place(vms, { replicas: 1, memMb: 128, cpu: 1, needsKvm: true }).ok).toBe(false);
});
