import { expect, test } from "bun:test";
import { slotsOf } from "@/deploy/replica-start";

// Bug placement-stacks-replicas: a replica's size came from service.memoryMb and cpuMillicores, which only a custom class
// records. A named class (nano to large) counted as 0 MB and 0 CPU, so a VM's free capacity never went down and the
// scheduler could overcommit it. A loaded replica is sized by its class, as a new one is (sizingOf).
test("a loaded replica of a named class takes its class's memory and CPU from its VM", () => {
  const worker = {
    id: "vm-a",
    roles: ["worker"],
    state: "ready",
    capabilities: { kvm: false, vtpm: false, cpus: 2, memoryMb: 4096, diskMb: 10_000 },
    replicaBlock: null,
  };
  const loaded = {
    id: "r-1",
    releaseId: "rel-1",
    vmId: "vm-a",
    ip: null,
    status: "running",
    serviceId: "svc-1",
    imageDigest: `sha256:${"a".repeat(64)}`,
    releaseNumber: 1,
    resourceClass: "small",
    memoryMb: null,
    cpuMillicores: null,
  };
  const custom = {
    ...loaded,
    id: "r-2",
    resourceClass: "custom",
    memoryMb: 300,
    cpuMillicores: 200,
  };
  expect(slotsOf([worker], [loaded, custom])).toEqual([
    {
      id: "vm-a",
      roles: ["worker"],
      kvm: false,
      freeMemMb: 4096 - 512 - 300,
      freeCpu: 2000 - 500 - 200,
      state: "ready",
    },
  ]);
});
