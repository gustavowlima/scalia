import { expect, test } from "bun:test";
import { toVm, vmFields } from "@/rpc/pg-vm";

// T047: the server detail reads the capacity, address, versions and boot time from the VM row the boot report writes.
const row = {
  id: "vm-1",
  orgId: "org-1",
  name: "worker-1",
  roles: ["worker"],
  capabilities: { kvm: false, vtpm: false, cpus: 4, memoryMb: 8192, diskMb: 51200 },
  wgIp: "10.200.0.4",
  replicaBlock: "3",
  deliveryPublicKey: null,
  osDigest: null,
  expectedOsDigest: null,
  state: "ready" as const,
  lastSeenAt: new Date("2026-11-29T04:00:00.000Z"),
  versions: { agent: "0.0.0", edge: "v2.11.9", docker: "5.7.0" },
  bootedAt: new Date("2026-11-28T01:13:26.000Z"),
  certSerial: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

test("a VM row gives the record its capacity, address, versions and boot time", () => {
  expect(toVm(row as Parameters<typeof toVm>[0])).toMatchObject({
    capacity: { cpus: 4, memoryMb: 8192, diskMb: 51200 },
    address: "10.200.0.4",
    versions: { agent: "0.0.0", edge: "v2.11.9", docker: "5.7.0" },
    bootedAt: "2026-11-28T01:13:26.000Z",
  });
});

test("a put without versions or boot time keeps the stored ones", () => {
  const fields = vmFields({
    id: "vm-1",
    orgId: "org-1",
    name: "worker-1",
    roles: ["worker"],
    state: "ready",
  });
  expect("versions" in fields).toBe(false);
  expect("bootedAt" in fields).toBe(false);
});
