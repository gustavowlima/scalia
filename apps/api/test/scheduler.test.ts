import { expect, test } from "bun:test";
import { place } from "@/scheduler/schedule";

const vms = [
  { id: "vm-a", roles: ["worker"], kvm: false, freeMemMb: 1024, freeCpu: 2 },
  { id: "vm-b", roles: ["worker"], kvm: false, freeMemMb: 512, freeCpu: 2 },
  { id: "vm-c", roles: ["control"], kvm: false, freeMemMb: 4096, freeCpu: 8 },
];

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
